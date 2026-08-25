import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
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

test("default box runtime is local-docker on linux and remote elsewhere", async () => {
  const { defaultSandBoxRuntime } = await loadTs("source/shared/box-runtime.ts");
  assert.equal(defaultSandBoxRuntime("linux"), "local-docker");
  assert.equal(defaultSandBoxRuntime("darwin"), "remote");
  assert.equal(defaultSandBoxRuntime("win32"), "remote");
});

test("settings store uses defaultSandBoxRuntime", async () => {
  const source = await readFile(path.join(repoRoot, "source/shared/node/settings/sand-settings-store.ts"), "utf8");
  assert.match(source, /defaultSandBoxRuntime/);
  assert.doesNotMatch(source, /getBoxRuntime\(\): SandBoxRuntime \{ return this\.load\(\)\.boxRuntime \?\? DEFAULT_SAND_BOX_RUNTIME; \}/);
});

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

test("linux stage source does not resolve the Darwin runtime app", async () => {
  const source = await readFile(path.join(repoRoot, "scripts/linux-stage.mjs"), "utf8");
  assert.doesNotMatch(source, /resolveRuntimeApp/);
  assert.doesNotMatch(source, /buildAsar\(/);
  assert.match(source, /applyOriginalRendererRouterPatch/);
  assert.match(source, /assertNoMachO/);
  assert.match(source, /mkdtemp/);
  assert.match(source, /rename\(/);
});

test("linux native rebuild refuses to copy Darwin addons", async () => {
  const source = await readFile(path.join(repoRoot, "scripts/lib/linux-native-rebuild.mjs"), "utf8");
  assert.match(source, /assertNoMachO/);
  assert.doesNotMatch(source, /asar\.unpacked/);
});

test("linux start prepends ~/.local/bin and requires a display", async () => {
  const source = await readFile(path.join(repoRoot, "scripts/linux-start.mjs"), "utf8");
  assert.match(source, /WAYLAND_DISPLAY/);
  assert.match(source, /\.local", "bin"/);
  assert.match(source, /SAND_DISABLE_UPDATES/);
  assert.match(source, /tree_sitter_runtime_binding\.node/);
  assert.match(source, /tree_sitter_bash_binding\.node/);
  assert.match(source, /child\.on\("error"/);
  assert.doesNotMatch(source, /Grok Bot\.app/);
});

test("package.json exposes linux bootstrap/build/start", async () => {
  const pkg = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8"));
  assert.equal(pkg.scripts["linux:bootstrap"], "node scripts/bootstrap-linux-runtime.mjs");
  assert.equal(pkg.scripts["linux:build"], "node scripts/linux-stage.mjs");
  assert.equal(pkg.scripts["linux:start"], "node scripts/linux-start.mjs");
});

test("linux native rebuild downloads electronVersion headers and keeps ABI 146", async () => {
  const source = await readFile(path.join(repoRoot, "scripts/lib/linux-native-rebuild.mjs"), "utf8");
  assert.match(source, /node-v\$\{electronVersion\}-headers\.tar\.gz/);
  assert.doesNotMatch(source, /node-v\$\{electronNodeVersion\}-headers\.tar\.gz/);
  assert.match(source, /electronNodeVersion = "24\.15\.0"/);
  assert.match(source, /electronAbi = "146"/);
});

test("stageUsesBetterSqlite3 ignores dist/deps/better-sqlite3", async () => {
  const { stageUsesBetterSqlite3 } = await import("../scripts/lib/linux-native-rebuild.mjs");
  const root = await mkdtemp(path.join(os.tmpdir(), "linux-better-sqlite3-"));
  try {
    await mkdir(path.join(root, "dist", "deps", "better-sqlite3"), { recursive: true });
    await mkdir(path.join(root, "dist", "electron-main"), { recursive: true });
    await writeFile(path.join(root, "dist", "deps", "better-sqlite3", "index.js"), 'require("better-sqlite3");\n');
    await writeFile(path.join(root, "dist", "electron-main", "main.cjs"), "export {}\n");
    assert.equal(await stageUsesBetterSqlite3(root), false);
    await writeFile(path.join(root, "dist", "electron-main", "main.cjs"), 'require("better-sqlite3");\n');
    assert.equal(await stageUsesBetterSqlite3(root), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("assertLinuxStageReady requires ELF tree-sitter addons", async () => {
  const { assertLinuxStageReady, linuxTreeSitterAddonRelatives } = await import("../scripts/linux-stage.mjs");
  assert.ok(linuxTreeSitterAddonRelatives.includes("dist/deps/tree-sitter/build/Release/tree_sitter_runtime_binding.node"));
  assert.ok(linuxTreeSitterAddonRelatives.includes("dist/deps/tree-sitter-bash/build/Release/tree_sitter_bash_binding.node"));
  const root = await mkdtemp(path.join(os.tmpdir(), "linux-stage-ready-"));
  try {
    await assert.rejects(() => assertLinuxStageReady(root), /Linux stage is missing/);
    for (const relative of ["dist/electron-main/main.cjs", "dist/renderer/index.html"]) {
      const dest = path.join(root, relative);
      await mkdir(path.dirname(dest), { recursive: true });
      await writeFile(dest, "ok");
    }
    await assert.rejects(() => assertLinuxStageReady(root), /tree_sitter_runtime_binding\.node/);
    const required = [
      "dist/electron-main/main.cjs",
      "dist/renderer/index.html",
      ...linuxTreeSitterAddonRelatives,
    ];
    for (const relative of required) {
      const dest = path.join(root, relative);
      await mkdir(path.dirname(dest), { recursive: true });
      await writeFile(dest, relative.endsWith(".node") ? Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0, 0, 0, 0]) : "ok");
    }
    await assert.rejects(() => assertLinuxStageReady(root), /ELF/);
    for (const relative of linuxTreeSitterAddonRelatives) {
      await writeFile(path.join(root, relative), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0, 0, 0]));
    }
    await assertLinuxStageReady(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("extract helper tries 7zz after 7z", async () => {
  const { sevenZExtractCandidates, asarExtractFailureMessage, extractAsarFromDmg } = await import("../scripts/lib/linux-asar-extract.mjs");
  const previousZ = process.env.GROK_BOT_7Z;
  const previousZz = process.env.GROK_BOT_7ZZ;
  delete process.env.GROK_BOT_7Z;
  delete process.env.GROK_BOT_7ZZ;
  try {
    const candidates = sevenZExtractCandidates();
    assert.ok(candidates.indexOf("7z") >= 0);
    assert.ok(candidates.indexOf("7zz") > candidates.indexOf("7z"));
    process.env.GROK_BOT_7ZZ = "/opt/custom-7zz";
    const withZz = sevenZExtractCandidates();
    assert.ok(withZz.indexOf("/opt/custom-7zz") > withZz.indexOf("7z"));
    assert.equal(withZz.includes("7zz"), false);
  } finally {
    if (previousZ === undefined) delete process.env.GROK_BOT_7Z;
    else process.env.GROK_BOT_7Z = previousZ;
    if (previousZz === undefined) delete process.env.GROK_BOT_7ZZ;
    else process.env.GROK_BOT_7ZZ = previousZz;
  }

  const message = asarExtractFailureMessage("/tmp/Grok_Bot_0.18.0.dmg");
  assert.match(message, /APFS/);
  assert.match(message, /p7zip/);
  assert.match(message, /6665408168466f9cacc6087e917890c17f59d2e2e9c2404a5c4a59ad79c1de58/);
  assert.match(message, /\.cache\/linux\/app\.asar/);

  const root = await mkdtemp(path.join(os.tmpdir(), "linux-asar-fail-"));
  try {
    const dmg = path.join(root, "fake.dmg");
    await writeFile(dmg, "not-a-dmg");
    await assert.rejects(
      () => extractAsarFromDmg(dmg, path.join(root, "work")),
      /APFS[\s\S]*p7zip[\s\S]*6665408168466f9cacc6087e917890c17f59d2e2e9c2404a5c4a59ad79c1de58[\s\S]*\.cache\/linux\/app\.asar/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
