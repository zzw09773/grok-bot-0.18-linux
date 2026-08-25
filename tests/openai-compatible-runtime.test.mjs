import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { transform } from "esbuild";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadRuntime() {
  const source = await readFile(path.join(repoRoot, "source/shared/node/openai-compatible-runtime.ts"), "utf8");
  const { code: output } = await transform(source, { format: "esm", loader: "ts", target: "es2022" });
  return import(`data:text/javascript;base64,${Buffer.from(output).toString("base64")}`);
}

test("normalizes OpenAI-compatible /v1 URLs and Docker loopback", async () => {
  const runtime = await loadRuntime();
  assert.equal(runtime.normalizeOpenAiCompatibleBaseUrl("http://127.0.0.1:11434"), "http://127.0.0.1:11434/v1");
  assert.equal(runtime.normalizeOpenAiCompatibleBaseUrl("http://127.0.0.1:8000/v1/models"), "http://127.0.0.1:8000/v1");
  assert.equal(
    runtime.rewriteLoopbackForDockerBox("http://127.0.0.1:11434/v1", { SAND_IN_DOCKER_BOX: "1" }),
    "http://host.docker.internal:11434/v1",
  );
});

test("lists models from an OpenAI-compatible endpoint without auto-selecting", async () => {
  const runtime = await loadRuntime();
  runtime.resetOpenAiCompatibleRuntimeCache();
  const snapshot = await runtime.probeOpenAiCompatibleRuntime({
    baseUrl: "http://127.0.0.1:11434/v1",
    apiKey: "local",
    env: {},
    fetch: async (url) => {
      assert.equal(String(url), "http://127.0.0.1:11434/v1/models");
      return new Response(JSON.stringify({ data: [{ id: "llama3.2", n_ctx: 131072 }, { id: "qwen2.5" }] }), { status: 200 });
    },
  });
  assert.equal(snapshot.reachable, true);
  assert.equal(snapshot.modelId, null);
  assert.equal(snapshot.models.length, 2);
  assert.equal(snapshot.models[0].contextWindow, 131072);
  assert.equal(snapshot.contextWindow, null);
});
