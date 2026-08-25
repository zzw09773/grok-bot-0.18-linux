const DEFAULT_PLACEHOLDER_BASE_URL = "http://127.0.0.1:11434/v1";
const PROBE_TIMEOUT_MS = 2_500;
const CACHE_TTL_MS = 15_000;
const MIN_CONTEXT_WINDOW = 1_024;
const MAX_CONTEXT_WINDOW = 10_000_000;
const CONTEXT_WINDOW_KEYS = [
  "max_model_len",
  "max_model_length",
  "context_length",
  "max_seq_len",
  "max_sequence_length",
  "n_ctx",
] as const;

export const LOCAL_OPENAI_API_KEY_SECRET = "LOCAL_SERVER_API_KEY";

export interface OpenAiCompatibleModel {
  readonly id: string;
  readonly contextWindow: number | null;
}

export interface OpenAiCompatibleSnapshot {
  readonly reachable: boolean;
  readonly openaiBaseUrl: string;
  readonly models: readonly OpenAiCompatibleModel[];
  readonly modelId: string | null;
  readonly contextWindow: number | null;
  readonly source: "env" | "model-card" | "unknown";
  readonly detail: string;
}

export interface OpenAiCompatibleProbeOptions {
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly model?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

type CacheEntry = { readonly key: string; readonly snapshot: OpenAiCompatibleSnapshot; readonly expiresAt: number };

let cache: CacheEntry | null = null;

export function resetOpenAiCompatibleRuntimeCache(): void {
  cache = null;
}

export function peekLocalOpenAiContextWindow(): number | null {
  return cache?.snapshot.contextWindow ?? null;
}

export function peekOpenAiCompatibleRuntime(): OpenAiCompatibleSnapshot | null {
  return cache?.snapshot ?? null;
}

export function parsePositiveContextWindow(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const rounded = Math.floor(value);
    return rounded >= MIN_CONTEXT_WINDOW && rounded <= MAX_CONTEXT_WINDOW ? rounded : null;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return parsePositiveContextWindow(Number(value.trim()));
  return null;
}

export function extractContextWindowFromModelCard(card: unknown): number | null {
  if (typeof card !== "object" || card == null || Array.isArray(card)) return null;
  const record = card as Record<string, unknown>;
  for (const key of CONTEXT_WINDOW_KEYS) {
    const found = parsePositiveContextWindow(record[key]);
    if (found != null) return found;
  }
  for (const nestedKey of ["meta", "metadata"] as const) {
    const found = extractContextWindowFromModelCard(record[nestedKey]);
    if (found != null) return found;
  }
  return null;
}

export function rewriteLoopbackForDockerBox(baseUrl: string, env: NodeJS.ProcessEnv = process.env): string {
  if (baseUrl.length === 0) return baseUrl;
  const inBox = env.SAND_IN_DOCKER_BOX === "1" || env.SAND_BOX_RUNTIME === "local-docker";
  if (!inBox) return baseUrl;
  return baseUrl.replace(/:\/\/(127\.0\.0\.1|localhost)(?=[:/]|$)/i, "://host.docker.internal");
}

export function normalizeOpenAiCompatibleBaseUrl(raw: string, fallback = DEFAULT_PLACEHOLDER_BASE_URL): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (trimmed.length === 0) return fallback;
  if (/\/v1$/i.test(trimmed)) return trimmed;
  if (/\/v1\/models$/i.test(trimmed)) return trimmed.replace(/\/models$/i, "");
  return `${trimmed}/v1`;
}

export function envContextWindowOverride(env: NodeJS.ProcessEnv = process.env): number | null {
  return parsePositiveContextWindow(
    env.SAND_LOCAL_OPENAI_MAX_MODEL_LEN?.trim()
    || env.SAND_VLLM_MAX_MODEL_LEN?.trim()
    || env.SAND_VLLM_CONTEXT_WINDOW?.trim(),
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value != null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function modelIdFromCard(card: Record<string, unknown>): string | null {
  if (typeof card.id === "string" && card.id.length > 0) return card.id;
  if (typeof card.root === "string" && card.root.length > 0) return card.root;
  if (typeof card.name === "string" && card.name.length > 0) return card.name;
  return null;
}

export function parseOpenAiCompatibleModels(payload: unknown): OpenAiCompatibleModel[] {
  const root = asRecord(payload);
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(root?.data)
      ? root.data
      : root != null
        ? [root]
        : [];
  const models: OpenAiCompatibleModel[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const card = asRecord(item);
    if (card == null) continue;
    const id = modelIdFromCard(card);
    if (id == null || seen.has(id)) continue;
    seen.add(id);
    models.push({ id, contextWindow: extractContextWindowFromModelCard(card) });
  }
  return models;
}

async function fetchJson(url: string, apiKey: string, fetchImpl: typeof fetch): Promise<unknown> {
  const response = await fetchImpl(url, {
    headers: { accept: "application/json", authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  return await response.json();
}

function resolveApiKey(options: OpenAiCompatibleProbeOptions, env: NodeJS.ProcessEnv): string {
  const explicit = options.apiKey?.trim();
  if (explicit) return explicit;
  const fromEnv = env.SAND_LOCAL_OPENAI_API_KEY?.trim() || env.SAND_VLLM_API_KEY?.trim() || env.VLLM_API_KEY?.trim();
  return fromEnv && fromEnv.length > 0 ? fromEnv : "local";
}

function cacheKey(baseUrl: string, apiKey: string, model: string | undefined): string {
  return `${baseUrl}\0${apiKey}\0${model ?? ""}`;
}

export async function probeOpenAiCompatibleRuntime(options: OpenAiCompatibleProbeOptions = {}): Promise<OpenAiCompatibleSnapshot> {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const openaiBaseUrl = rewriteLoopbackForDockerBox(normalizeOpenAiCompatibleBaseUrl(
    options.baseUrl?.trim()
    || env.SAND_LOCAL_OPENAI_BASE_URL?.trim()
    || env.SAND_VLLM_BASE_URL?.trim()
    || "",
    "",
  ), env);
  const preferredModel = options.model?.trim() || env.SAND_LOCAL_OPENAI_MODEL?.trim() || env.SAND_VLLM_MODEL?.trim() || undefined;
  const apiKey = resolveApiKey(options, env);
  const envWindow = envContextWindowOverride(env);

  if (openaiBaseUrl.length === 0) {
    return {
      reachable: false,
      openaiBaseUrl: DEFAULT_PLACEHOLDER_BASE_URL,
      models: [],
      modelId: preferredModel ?? null,
      contextWindow: envWindow,
      source: envWindow != null ? "env" : "unknown",
      detail: "Enter an OpenAI-compatible endpoint, then load models.",
    };
  }

  const key = cacheKey(openaiBaseUrl, apiKey, preferredModel);
  if (cache != null && cache.key === key && cache.expiresAt > now() && options.env == null && options.fetch == null) return cache.snapshot;

  try {
    const payload = await fetchJson(`${openaiBaseUrl}/models`, apiKey, fetchImpl);
    const models = parseOpenAiCompatibleModels(payload);
    const selected = preferredModel
      ? models.find(model => model.id === preferredModel) ?? null
      : null;
    const modelId = selected?.id ?? preferredModel ?? null;
    const cardWindow = selected?.contextWindow ?? null;
    const contextWindow = envWindow ?? cardWindow;
    const snapshot: OpenAiCompatibleSnapshot = {
      reachable: true,
      openaiBaseUrl,
      models,
      modelId,
      contextWindow,
      source: envWindow != null ? "env" : cardWindow != null ? "model-card" : "unknown",
      detail: models.length === 0
        ? `Reached ${openaiBaseUrl}, but /v1/models returned no ids.`
        : contextWindow != null
          ? `${models.length} model${models.length === 1 ? "" : "s"} available. ${modelId ?? "Select a model"} · ${contextWindow} ctx.`
          : `${models.length} model${models.length === 1 ? "" : "s"} available. Context window was not advertised; compact will wait for an overflow unless you set SAND_LOCAL_OPENAI_MAX_MODEL_LEN.`,
    };
    cache = { key, snapshot, expiresAt: now() + CACHE_TTL_MS };
    return snapshot;
  } catch (error) {
    const snapshot: OpenAiCompatibleSnapshot = {
      reachable: false,
      openaiBaseUrl,
      models: [],
      modelId: preferredModel ?? null,
      contextWindow: envWindow,
      source: envWindow != null ? "env" : "unknown",
      detail: error instanceof Error ? error.message : String(error),
    };
    cache = { key, snapshot, expiresAt: now() + 5_000 };
    return snapshot;
  }
}

export async function ensureOpenAiCompatibleRuntime(options: OpenAiCompatibleProbeOptions = {}): Promise<OpenAiCompatibleSnapshot> {
  const snapshot = await probeOpenAiCompatibleRuntime(options);
  if (!snapshot.reachable) throw new Error(snapshot.detail);
  if (snapshot.modelId == null || snapshot.modelId.length === 0) throw new Error("Load models from the endpoint, then select one in Settings → Router.");
  return snapshot;
}
