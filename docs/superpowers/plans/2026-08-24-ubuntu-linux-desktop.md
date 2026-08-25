# Ubuntu Linux desktop v1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On Ubuntu x86_64, `npm run linux:start` opens the checksum-pinned Grok Bot 0.18 renderer with reconstructed runtimes and a default Claude Code router, and one chat turn completes.

**Architecture:** Keep the macOS `.app` toolchain untouched. Add a parallel Linux path that extracts the pinned `app.asar` with `7z` (no `hdiutil`), hydrates `src/app/dist`, compiles reconstructed `source/` runtimes, rebuilds Linux Electron ABI natives, applies the existing Router settings renderer patch, and launches npm `electron@42.1.0` against `.build/linux`.

**Tech Stack:** Node 26.5.x for host scripts, Electron 42.1.0 (ABI 146) as the Linux shell, `@electron/asar`, `7z`, existing esbuild production activations, `@anthropic-ai/claude-agent-sdk` + local `claude` CLI.

**Spec:** `docs/superpowers/specs/2026-08-24-ubuntu-linux-desktop-design.md`

## Global Constraints

- Do not modify `scripts/package-macos.mjs`, `scripts/bootstrap-runtime.mjs`, or `scripts/lib/system-tools.mjs`.
- Do not copy Darwin Mach-O `.node` files or `Grok Bot.app` into `.build/linux`.
- Official renderer bytes stay pinned except `scripts/lib/router-renderer-patch.mjs`.
- Default Linux inference provider is `"claude-code"`; Darwin/Windows stay `"cursor"`.
- v1 is `npm run linux:start`, not AppImage/deb.
- Cursor/Codex/OpenRouter and local Docker sandbox are not v1 gates.
- Do not print or commit `~/.claude/.credentials.json` contents.
- Do not `git commit` unless the user explicitly asks; skip every Commit step until then.
- Host Node for `npm ci` / scripts: `>=26.5.0 <27` (`package.json` `engines`). Install via nvm if the machine is on Node 22. App runtime is Electron 42's bundled Node.
- This environment's user-facing replies stay Traditional Chinese; code, comments, commits, and plan files stay English.

## File map

Create:

- `scripts/lib/linux-native-guard.mjs` — Mach-O detection; refuse Darwin natives in a tree
- `scripts/lib/linux-asar-extract.mjs` — find `7z`, extract DMG, locate `app.asar`
- `scripts/bootstrap-linux-runtime.mjs` — download/verify DMG, extract asar, hydrate `src/app/dist`
- `scripts/lib/linux-native-rebuild.mjs` — rebuild tree-sitter + better-sqlite3 for Electron 42 linux
- `scripts/linux-stage.mjs` — stage `.build/linux` from hydrated renderer + clean reconstructed runtimes
- `scripts/linux-start.mjs` — spawn npm electron with PATH and env
- `tests/linux-stage.test.mjs` — unit tests for guard, extract helpers, defaults, script invariants

Modify:

- `scripts/lib/config.mjs` — Linux cache/stage paths
- `source/shared/inference-router.ts` — `defaultSandInferenceProvider(platform)`
- `source/shared/node/settings/sand-settings-store.ts` — use that default
- `package.json` — `linux:bootstrap`, `linux:build`, `linux:start`
- `README.md` — Ubuntu v1 section

Do not modify:

- `scripts/package-macos.mjs`
- `scripts/bootstrap-runtime.mjs`
- `scripts/lib/system-tools.mjs`
- `frontend/` recovered Router default (not the packaged UI)

---

### Task 1: Linux default inference provider

**Files:**
- Modify: `source/shared/inference-router.ts`
- Modify: `source/shared/node/settings/sand-settings-store.ts:158`
- Test: `tests/linux-stage.test.mjs`

**Interfaces:**
- Consumes: existing `SandInferenceProvider`
- Produces: `defaultSandInferenceProvider(platform?: NodeJS.Platform): SandInferenceProvider`

- [ ] **Step 1: Write the failing test**

Create `tests/linux-stage.test.mjs`:

```js
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadTs(relative) {
  const source = await readFile(path.join(repoRoot, relative), "utf8");
  const { code } = await transform(source, { format: "esm", loader: "ts", target: "es2022" });
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
}

test("default inference provider is claude-code on linux and cursor elsewhere", async () => {
  const { defaultSandInferenceProvider } = await loadTs("source/shared/inference-router.ts");
  assert.equal(defaultSandInferenceProvider("linux"), "claude-code");
  assert.equal(defaultSandInferenceProvider("darwin"), "cursor");
  assert.equal(defaultSandInferenceProvider("win32"), "cursor");
});

test("settings store uses defaultSandInferenceProvider", async () => {
  const source = await readFile(path.join(repoRoot, "source/shared/node/settings/sand-settings-store.ts"), "utf8");
  assert.match(source, /defaultSandInferenceProvider/);
  assert.doesNotMatch(source, /getInferenceProvider\(\): SandInferenceProvider \{ return this\.load\(\)\.inferenceProvider \?\? "cursor"; \}/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/linux-stage.test.mjs`
Expected: FAIL (`defaultSandInferenceProvider` is not exported)

- [ ] **Step 3: Write minimal implementation**

In `source/shared/inference-router.ts` add:

```ts
export function defaultSandInferenceProvider(platform: NodeJS.Platform = process.platform): SandInferenceProvider {
  return platform === "linux" ? "claude-code" : "cursor";
}
```

In `source/shared/node/settings/sand-settings-store.ts`:

- Import `defaultSandInferenceProvider` from `../../inference-router.js` (the file already imports from that module).
- Change `getInferenceProvider()` to:

```ts
getInferenceProvider(): SandInferenceProvider {
  return this.load().inferenceProvider ?? defaultSandInferenceProvider();
}
```

- [ ] **Step 4: Run the tests and make sure they pass**

Run: `node --test tests/linux-stage.test.mjs`
Expected: PASS both tests.

Run: `node --test tests/router-settings.test.mjs`
Expected: PASS unchanged (recovered frontend still defaults to Cursor).

- [ ] **Step 5: Commit**

Skip unless the user asked to commit.

```bash
git add source/shared/inference-router.ts source/shared/node/settings/sand-settings-store.ts tests/linux-stage.test.mjs
git commit -m "$(cat <<'EOF'
feat: default Linux inference router to Claude Code

EOF
)"
```

---

### Task 2: Mach-O native guard

**Files:**
- Create: `scripts/lib/linux-native-guard.mjs`
- Modify: `tests/linux-stage.test.mjs`

**Interfaces:**
- Consumes: a filesystem tree
- Produces:
  - `isMachO(bytes: Uint8Array): boolean`
  - `assertNoMachO(root: string): Promise<void>` throws if any `*.node` or extensionless executable under `root` has Mach-O magic

Mach-O magics (big- or little-endian): `feedface`, `feedfacf`, `cefaedfe`, `cffaedfe`, fat `cafebabe` / `bebafeca`. ELF starts with `\x7fELF`.

- [ ] **Step 1: Write the failing test**

Append to `tests/linux-stage.test.mjs`:

```js
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import os from "node:os";

test("assertNoMachO rejects Darwin node addons and accepts ELF", async () => {
  const { assertNoMachO, isMachO } = await import("../scripts/lib/linux-native-guard.mjs");
  const macho = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0, 0, 0, 0]);
  const elf = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0, 0, 0]);
  assert.equal(isMachO(macho), true);
  assert.equal(isMachO(elf), false);

  const root = await mkdtemp(path.join(os.tmpdir(), "linux-native-guard-"));
  try {
    const dest = path.join(root, "dist", "deps");
    await mkdir(dest, { recursive: true });
    await writeFile(path.join(dest, "better_sqlite3.node"), macho);
    await assert.rejects(() => assertNoMachO(root), /Mach-O/);
    await writeFile(path.join(dest, "better_sqlite3.node"), elf);
    await assertNoMachO(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/linux-stage.test.mjs`
Expected: FAIL (module missing)

- [ ] **Step 3: Write minimal implementation**

`scripts/lib/linux-native-guard.mjs`:

```js
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

const MACHO = new Set([
  0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca,
]);

export function isMachO(bytes) {
  if (bytes.length < 4) return false;
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return MACHO.has(view.readUInt32BE(0)) || MACHO.has(view.readUInt32LE(0));
}

async function walk(root, files = []) {
  let entries;
  try { entries = await readdir(root, { withFileTypes: true }); }
  catch (error) { if (error && error.code === "ENOENT") return files; throw error; }
  for (const entry of entries) {
    const target = path.join(root, entry.name);
    if (entry.isDirectory()) await walk(target, files);
    else if (entry.isFile()) files.push(target);
  }
  return files;
}

export async function assertNoMachO(root) {
  for (const file of await walk(root)) {
    if (!file.endsWith(".node") && path.extname(file) !== "") continue;
    const bytes = await readFile(file);
    if (isMachO(bytes)) throw new Error(`Refusing Darwin Mach-O native: ${file}`);
  }
}
```

- [ ] **Step 4: Run the tests and make sure they pass**

Run: `node --test tests/linux-stage.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

Skip unless asked.

```bash
git add scripts/lib/linux-native-guard.mjs tests/linux-stage.test.mjs
git commit -m "feat: reject Mach-O natives in the Linux stage"
```

---

### Task 3: Linux bootstrap (DMG → verified asar → hydrate)

**Files:**
- Modify: `scripts/lib/config.mjs`
- Create: `scripts/lib/linux-asar-extract.mjs`
- Create: `scripts/bootstrap-linux-runtime.mjs`
- Modify: `tests/linux-stage.test.mjs`
- Modify: `package.json`

**Interfaces:**
- Consumes: `archivedDmg`, `cachedDmg`, `dmgUrl`, `dmgSha256`, `upstreamAsarSha256`, `hydrateSourcePayloadFromAsar` from `scripts/lib/runtime.mjs`
- Produces:
  - `resolveSevenZ(): string` — `7z` or `7za` on PATH, else throw
  - `findAsar(root: string): Promise<string>`
  - `extractAsarFromDmg(dmgPath: string, workDir: string): Promise<string>` path to extracted `app.asar`
  - `bootstrapLinuxRuntime(): Promise<{ asar: string, sha256: string, destination: string }>`

Do **not** import `SYSTEM_TOOLS`. Do **not** call `validateRuntimeApp`.

Add to `scripts/lib/config.mjs`:

```js
export const cachedLinuxDir = path.join(cacheDir, "linux");
export const cachedLinuxAsar = path.join(cachedLinuxDir, "app.asar");
export const linuxStageDir = path.join(buildDir, "linux");
export const linuxCleanBuildDir = path.join(buildDir, "linux-clean-runtime");
```

- [ ] **Step 1: Write the failing tests**

Append:

```js
test("linux bootstrap source does not use Darwin system tools", async () => {
  const bootstrap = await readFile(path.join(repoRoot, "scripts/bootstrap-linux-runtime.mjs"), "utf8");
  const extract = await readFile(path.join(repoRoot, "scripts/lib/linux-asar-extract.mjs"), "utf8");
  for (const source of [bootstrap, extract]) {
    assert.doesNotMatch(source, /system-tools/);
    assert.doesNotMatch(source, /hdiutil/);
    assert.doesNotMatch(source, /codesign/);
    assert.doesNotMatch(source, /ditto/);
    assert.doesNotMatch(source, /plutil/);
  }
});

test("findAsar returns the nested app.asar", async () => {
  const { findAsar } = await import("../scripts/lib/linux-asar-extract.mjs");
  const root = await mkdtemp(path.join(os.tmpdir(), "linux-asar-"));
  try {
    const nested = path.join(root, "Grok Bot.app", "Contents", "Resources");
    await mkdir(nested, { recursive: true });
    const asar = path.join(nested, "app.asar");
    await writeFile(asar, "not-a-real-asar");
    assert.equal(await findAsar(root), asar);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/linux-stage.test.mjs`
Expected: FAIL (files missing)

- [ ] **Step 3: Implement extract + bootstrap**

`scripts/lib/linux-asar-extract.mjs`:

- `resolveSevenZ()` uses `process.env.GROK_BOT_7Z` or `which 7z` / `7za` via `command -v` through `scripts/lib/process.mjs` `capture("/bin/sh", ["-lc", "command -v 7z || command -v 7za"])`.
- `findAsar(root)` walks files; if multiple `app.asar`, prefer a path containing `Contents/Resources/app.asar`, else throw.
- `extractAsarFromDmg(dmgPath, workDir)`:
  1. `run(sevenZ, ["x", dmgPath, \`-o${workDir}\`, "-y"])`
  2. `const direct = await findAsar(workDir).catch(() => null)`
  3. If missing, find inner `*.hfs` / `*.dmg` / `4.hfs` and `7z x` into `workDir/inner`, then `findAsar` again
  4. If still missing, throw naming `7z` and the DMG path

`scripts/bootstrap-linux-runtime.mjs`:

```js
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { access, copyFile, mkdir, rename, rm, stat } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import path from "node:path";
import { archivedDmg, cachedDmg, cachedLinuxAsar, cachedLinuxDir, dmgSha256, dmgUrl, upstreamAsarSha256 } from "./lib/config.mjs";
import { extractAsarFromDmg } from "./lib/linux-asar-extract.mjs";
import { hydrateSourcePayloadFromAsar } from "./lib/runtime.mjs";

async function exists(target) { try { await access(target); return true; } catch { return false; } }
async function sha256File(target) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(target)) hash.update(chunk);
  return hash.digest("hex");
}

async function ensureDmg() {
  await mkdir(path.dirname(cachedDmg), { recursive: true });
  if (await exists(cachedDmg) && await sha256File(cachedDmg) === dmgSha256) return cachedDmg;
  if (await exists(archivedDmg) && (await stat(archivedDmg)).size > 1024) {
    const digest = await sha256File(archivedDmg);
    if (digest !== dmgSha256) throw new Error(`Archived DMG checksum mismatch: expected ${dmgSha256}, got ${digest}`);
    await copyFile(archivedDmg, cachedDmg);
    return cachedDmg;
  }
  const response = await fetch(dmgUrl, { redirect: "follow" });
  if (!response.ok || response.body == null) throw new Error(`Download failed: HTTP ${response.status}`);
  const partial = `${cachedDmg}.partial`;
  await rm(partial, { force: true });
  await pipeline(Readable.fromWeb(response.body), createWriteStream(partial, { mode: 0o600 }));
  const digest = await sha256File(partial);
  if (digest !== dmgSha256) {
    await rm(partial, { force: true });
    throw new Error(`DMG checksum mismatch: expected ${dmgSha256}, got ${digest}`);
  }
  await rename(partial, cachedDmg);
  return cachedDmg;
}

export async function bootstrapLinuxRuntime() {
  if (await exists(cachedLinuxAsar) && await sha256File(cachedLinuxAsar) === upstreamAsarSha256) {
    return hydrateSourcePayloadFromAsar(cachedLinuxAsar);
  }
  const dmg = await ensureDmg();
  if (await sha256File(dmg) !== dmgSha256) throw new Error(`DMG checksum mismatch: expected ${dmgSha256}`);
  const work = path.join(cachedLinuxDir, "dmg-extract");
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  const extracted = await extractAsarFromDmg(dmg, work);
  if (await sha256File(extracted) !== upstreamAsarSha256) {
    throw new Error(`Upstream app.asar checksum mismatch: expected ${upstreamAsarSha256}`);
  }
  await mkdir(path.dirname(cachedLinuxAsar), { recursive: true });
  await copyFile(extracted, cachedLinuxAsar);
  return hydrateSourcePayloadFromAsar(cachedLinuxAsar);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await bootstrapLinuxRuntime();
  console.log(`Linux runtime ready: ${result.destination} (${result.sha256})`);
}
```

Treat archived LFS pointer files (`size <= 1024`) as absent so bootstrap downloads instead of hashing a pointer.

In `package.json` scripts add:

```json
"linux:bootstrap": "node scripts/bootstrap-linux-runtime.mjs"
```

- [ ] **Step 4: Run unit tests**

Run: `node --test tests/linux-stage.test.mjs`
Expected: PASS

Do not download the 155MB DMG in this task unless executing the live bootstrap later.

- [ ] **Step 5: Commit**

Skip unless asked.

---

### Task 4: Linux native rebuild + stage `.build/linux`

**Files:**
- Create: `scripts/lib/linux-native-rebuild.mjs`
- Create: `scripts/linux-stage.mjs`
- Modify: `package.json`
- Modify: `tests/linux-stage.test.mjs`

**Interfaces:**
- Consumes: `buildFidelityDistribution` + `prepareProductionActivations` path in `scripts/clean-build.mjs` (`buildFidelityDistribution`), `overlayCleanDistribution` from `scripts/lib/clean-build.mjs`, `applyOriginalRendererRouterPatch`, `assertNoMachO`, `linuxStageDir`, `linuxCleanBuildDir`, hydrated `src/app`
- Produces: directory `.build/linux` with `package.json` `"main": "dist/electron-main/main.cjs"`, reconstructed main/host/preload/coordinator, pinned patched renderer, Linux `.node` files only

Do **not** call `buildAsar()` (it requires `resolveRuntimeApp()` / Darwin `.app`).

Stage algorithm (`scripts/linux-stage.mjs`):

1. Require hydrated renderer: `src/app/dist/renderer/index.html` must exist; else throw `Run npm run linux:bootstrap first.`
2. `rm` + `mkdir` `linuxStageDir`
3. `cp` `src/app` → `linuxStageDir` (hydrated JS payload, including renderer)
4. Delete `linuxStageDir/dist/deps/**/*.node`, `linuxStageDir/dist/native/**` if present (Darwin leftovers must not survive)
5. Call `buildFidelityDistribution({ outputRoot: linuxCleanBuildDir })` from `scripts/clean-build.mjs` (the wrapper that runs production host/electron-main activations). If that export does not accept `outputRoot` today, pass it through: `buildBaseFidelityDistribution` already does (`scripts/lib/clean-build.mjs:260-261`). Thread `outputRoot` from `scripts/clean-build.mjs` `buildFidelityDistribution` options into `buildBaseFidelityDistribution`.
6. `overlayCleanDistribution(clean.outputRoot, { stageRoot: linuxStageDir, composition: clean.buildManifest.runtimeComposition })`
7. `applyOriginalRendererRouterPatch({ stageRoot: linuxStageDir })`
8. `rebuildLinuxElectronNatives({ stageRoot: linuxStageDir })`
9. `assertNoMachO(linuxStageDir)`
10. Confirm `linuxStageDir/dist/electron-main/main.cjs` and `linuxStageDir/dist/renderer/index.html` exist

`rebuildLinuxElectronNatives`:

- Tree-sitter: reuse `scripts/build-tree-sitter-electron.mjs` by ensuring `ELECTRON_HEADERS_DIR` is set. Resolve headers from `path.join(repoRoot, "node_modules/electron/dist")` only if they contain `node_version.h` with ABI 146; otherwise download `https://artifacts.electronjs.org/headers/dist/v42.1.0/node-v24.15.0-headers.tar.gz` into `.cache/linux/electron-headers` and unpack so `ELECTRON_HEADERS_DIR` points at the include root `build-tree-sitter-electron.mjs` already accepts.
- Copy rebuilt `tree-sitter` / `tree-sitter-bash` `.node` into `stageRoot/dist/deps/<package>/build/Release/` matching `source/packages/shell-exec/shell-parser.ts` packaged layout (`app.asar.unpacked/dist/deps`). Because v1 launches an unpacked directory, put files at `dist/deps/tree-sitter/build/Release/tree_sitter_runtime_binding.node` and `dist/deps/tree-sitter-bash/build/Release/tree_sitter_bash_binding.node` if that is what the loader resolves; if the loader uses `dist/node-deps` for unpackaged, also populate `dist/node-deps` via existing `stageNodeTreeSitterRuntime` / `scripts/build-tree-sitter-node.mjs` (safe on Linux).
- `better-sqlite3`: read version from `linuxStageDir/dist/deps/better-sqlite3/package.json` if present, else from `src/app/dist/deps/better-sqlite3/package.json`. `npm pack`/`npm install` that version into `.cache/linux/better-sqlite3-src` and `node-gyp rebuild` with the same `npm_config_runtime=electron` `npm_config_target=42.1.0` env as tree-sitter. Copy `build/Release/better_sqlite3.node` to `stageRoot/dist/deps/better-sqlite3/build/Release/better_sqlite3.node`. If no package.json exists after hydrate, throw telling the operator the asar lacked `dist/deps/better-sqlite3` — do not guess a version.

Also run `scripts/build-tree-sitter-node.mjs` (Node ABI, not Electron) because local-exec uses `dist/node-deps`.

- [ ] **Step 1: Write failing tests**

```js
test("linux stage source does not resolve the Darwin runtime app", async () => {
  const source = await readFile(path.join(repoRoot, "scripts/linux-stage.mjs"), "utf8");
  assert.doesNotMatch(source, /resolveRuntimeApp/);
  assert.doesNotMatch(source, /buildAsar\(/);
  assert.match(source, /applyOriginalRendererRouterPatch/);
  assert.match(source, /assertNoMachO/);
});

test("linux native rebuild refuses to copy Darwin addons", async () => {
  const source = await readFile(path.join(repoRoot, "scripts/lib/linux-native-rebuild.mjs"), "utf8");
  assert.match(source, /assertNoMachO/);
  assert.doesNotMatch(source, /asar\.unpacked/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/linux-stage.test.mjs`
Expected: FAIL (files missing)

- [ ] **Step 3: Implement rebuild + stage**

Implement the two scripts as specified. Thread `outputRoot` through `scripts/clean-build.mjs`:

```js
export async function buildFidelityDistribution(options = {}) {
  const {
    hostBindingManifest = process.env.GROK_BOT_HOST_BINDINGS_MANIFEST?.trim() || null,
    electronMainBindingManifest = process.env.GROK_BOT_ELECTRON_MAIN_BINDINGS_MANIFEST?.trim()
      || (existsSync(defaultElectronMainBindingManifestPath) ? defaultElectronMainBindingManifestPath : null),
    outputRoot,
    ...baseOptions
  } = options;
  const base = await buildBaseFidelityDistribution({ ...baseOptions, ...(outputRoot ? { outputRoot } : {}) });
  return attachCompositionAudit(await prepareProductionActivations(base, hostBindingManifest, electronMainBindingManifest, fidelityRuntimeComposition));
}
```

Do not change the Darwin default `outputRoot`.

Add script: `"linux:build": "node scripts/linux-stage.mjs"`

- [ ] **Step 4: Run unit tests**

Run: `node --test tests/linux-stage.test.mjs tests/router-settings.test.mjs tests/reconstructed-updater-guard.test.mjs`
Expected: PASS

Live `linux:build` happens in Task 5 after bootstrap.

- [ ] **Step 5: Commit**

Skip unless asked.

---

### Task 5: Linux start wrapper, npm scripts, README, live acceptance

**Files:**
- Create: `scripts/linux-start.mjs`
- Modify: `package.json`
- Modify: `README.md`
- Modify: `tests/linux-stage.test.mjs`
- Modify: `source/electron-main/window-chrome.ts` **only if** the first live launch has an undraggable frameless window. Default keep `{ frame: false, titleBarStyle: "default" }`. If switching, Linux-only `frame: true`.

**Interfaces:**
- Consumes: `linuxStageDir`, npm `electron` binary
- Produces: spawned Electron process; non-zero exit if no display or missing stage

`scripts/linux-start.mjs`:

```js
import { homedir } from "node:os";
import path from "node:path";
import { access } from "node:fs/promises";
import { linuxStageDir, repoRoot } from "./lib/config.mjs";
import { spawnProcess } from "./lib/process.mjs";

const display = process.env.DISPLAY || process.env.WAYLAND_DISPLAY;
if (!display) {
  console.error("linux:start requires a graphical session (DISPLAY or WAYLAND_DISPLAY).");
  process.exit(2);
}

await access(path.join(linuxStageDir, "dist/electron-main/main.cjs"));
await access(path.join(linuxStageDir, "dist/renderer/index.html"));

const electronBin = process.platform === "win32"
  ? path.join(repoRoot, "node_modules/electron/dist/electron.exe")
  : path.join(repoRoot, "node_modules/electron/dist/electron");

const home = homedir();
const pathPrefix = [path.join(home, ".local", "bin"), path.join(home, ".claude", "local")].join(path.delimiter);
const env = {
  ...process.env,
  PATH: `${pathPrefix}${path.delimiter}${process.env.PATH ?? ""}`,
  SAND_DISABLE_UPDATES: process.env.SAND_DISABLE_UPDATES ?? "1",
  SAND_DISABLE_SENTRY: process.env.SAND_DISABLE_SENTRY ?? "1",
  SAND_DISABLE_TELEMETRY: process.env.SAND_DISABLE_TELEMETRY ?? "1",
};

const child = spawnProcess(electronBin, [linuxStageDir], { env, stdio: "inherit" });
child.on("exit", (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});
```

If Electron reports the stage as unpackaged and skips production preload paths, set `env.SAND_PACKAGED = "1"` **only after** reading current `SAND_PACKAGED` consumers and confirming it selects unpacked `dist/deps` correctly. Prefer matching reconstructed Mac packaged behavior.

`package.json` scripts (final):

```json
"linux:bootstrap": "node scripts/bootstrap-linux-runtime.mjs",
"linux:build": "node scripts/linux-stage.mjs",
"linux:start": "node scripts/linux-start.mjs"
```

README section after Requirements (English, matching the file):

```markdown
## Ubuntu (experimental)

v1 runs on Ubuntu x86_64 with a graphical session, Node 26.5.x, Git LFS or network access to the pinned 0.18.0 DMG, and a local Claude Code login.

```sh
nvm install 26.5.0   # if host Node is not 26.5.x
npm ci
npm run linux:bootstrap
npm run linux:build
npm run linux:start
```

This uses npm `electron@42.1.0` and the checksum-pinned renderer. It is not an official Linux Grok Bot. macOS packaging commands still require Darwin.

Default router provider on Linux is Claude Code. Cursor/Codex/OpenRouter, the official updater, 1Password, WebAuthn signer, and AppImage packaging are out of v1 scope.
```

- [ ] **Step 1: Write the failing tests**

```js
test("linux start prepends ~/.local/bin and requires a display", async () => {
  const source = await readFile(path.join(repoRoot, "scripts/linux-start.mjs"), "utf8");
  assert.match(source, /WAYLAND_DISPLAY/);
  assert.match(source, /\.local", "bin"/);
  assert.match(source, /SAND_DISABLE_UPDATES/);
  assert.doesNotMatch(source, /Grok Bot\.app/);
});

test("package.json exposes linux bootstrap/build/start", async () => {
  const pkg = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8"));
  assert.equal(pkg.scripts["linux:bootstrap"], "node scripts/bootstrap-linux-runtime.mjs");
  assert.equal(pkg.scripts["linux:build"], "node scripts/linux-stage.mjs");
  assert.equal(pkg.scripts["linux:start"], "node scripts/linux-start.mjs");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/linux-stage.test.mjs`
Expected: FAIL until start script exists

- [ ] **Step 3: Implement start wrapper + README + scripts**

As specified.

- [ ] **Step 4: Run full unit tests**

Run: `node --test tests/*.test.mjs`
Expected: all PASS. Darwin packaging tests must still skip or pass without a `.app`.

- [ ] **Step 5: Live acceptance on this Ubuntu machine**

Prereqs: Node 26.5.x, `npm ci`, display session, Claude Code still signed in.

```sh
node -v                    # expect v26.5.x
npm ci
npm run linux:bootstrap    # downloads ~156MB DMG if LFS pointer
npm run linux:build
npm test
npm run linux:start
```

Acceptance (manual, record actual output in the handoff):

1. Window is visible and is the official 0.18 UI, not the Vite recovered shell.
2. Settings → Router exists; default provider is Claude Code; status is Ready (CLI at `~/.local/bin/claude`).
3. New conversation, send a short message, receive a non-empty assistant reply.
4. If frameless chrome cannot be dragged, switch Linux `windowChromeOptions` to `{ frame: true }` and re-stage. Do not change Darwin/Win32.
5. If Chromium sandbox already fails, reconstructed main already sets `no-sandbox` and `disable-gpu` — do not pile extra flags first.

If `linux:bootstrap` cannot extract the DMG with `7z`, stop and report the `7z` output. Do not silently skip checksums. Windows NSIS fallback is allowed only if the extracted asar SHA-256 equals `6665408168466f9cacc6087e917890c17f59d2e2e9c2404a5c4a59ad79c1de58`.

- [ ] **Step 6: Commit**

Skip unless asked.

---

## Self-review

| Spec requirement | Task |
|---|---|
| `linux:bootstrap` verifies DMG + asar hashes | Task 3 |
| `linux:build` compiles reconstructed runtimes, Linux natives, no Mach-O | Task 2 + 4 |
| `linux:start` opens official renderer | Task 5 |
| Router default Claude Code + local CLI PATH | Task 1 + 5 |
| One chat turn | Task 5 live acceptance |
| `npm test` still green | Task 5 |
| No AppImage, no Darwin toolchain edits, no official-renderer rewrite | File map + constraints |
| Router patch applied on Linux | Task 4 |
| Docker sandbox stretch, not a gate | omitted on purpose |

No TBD/TODO placeholders remain. Types: `defaultSandInferenceProvider` is the only new shared symbol; settings store and tests use that name.
