import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleeper = path.join(repoRoot, "tests", "fixtures", "local-exec-sleeper.mjs");

async function loadNative() {
  const outdir = await mkdtemp(path.join(os.tmpdir(), "linux-process-identity-"));
  const outfile = path.join(outdir, "local-exec-native.mjs");
  try {
    await build({
      absWorkingDir: repoRoot,
      entryPoints: ["source/electron-main/local-exec/local-exec-native.ts"],
      outfile,
      bundle: true,
      format: "esm",
      platform: "node",
      packages: "external",
    });
    return { module: await import(pathToFileURL(outfile).href), outdir };
  } catch (error) {
    await rm(outdir, { recursive: true, force: true });
    throw error;
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("linux process identity keeps UTF-8 argv that C-locale ps replaces with question marks", async () => {
  const { module, outdir } = await loadNative();
  const token = "cjk-generation-token";
  const child = spawn(process.execPath, [sleeper, `--sand-local-exec-generation=${token}`], {
    stdio: "ignore",
  });
  try {
    await new Promise((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    assert.ok(child.pid);
    let identity = null;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      identity = module.readProcessIdentity(child.pid, "linux");
      if (identity != null) break;
      await delay(25);
    }
    assert.ok(identity);
    assert.match(identity.command, /桌面/);
    assert.doesNotMatch(identity.command, /\?{2,}/);
    assert.equal(
      module.commandCarriesLocalExecGeneration(identity.command, sleeper, token),
      true,
    );
  } finally {
    child.kill("SIGKILL");
    await rm(outdir, { recursive: true, force: true });
  }
});
