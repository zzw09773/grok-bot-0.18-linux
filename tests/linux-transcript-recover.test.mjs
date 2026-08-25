import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadMirror() {
  const outdir = await mkdtemp(path.join(os.tmpdir(), "transcript-mirror-build-"));
  const outfile = path.join(outdir, "transcript-mirror.mjs");
  await build({
    absWorkingDir: repoRoot,
    entryPoints: ["source/host/transcript-mirror/transcript-mirror.ts"],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
  });
  const module = await import(pathToFileURL(outfile).href);
  return { module, outdir };
}

test("journal prepare without recover throws the introduction error", async () => {
  const { module, outdir } = await loadMirror();
  const dir = await mkdtemp(path.join(os.tmpdir(), "transcript-recover-"));
  try {
    const deriver = {
      initial: async () => [],
      derive: async () => ({ occurrences: [] }),
    };
    const mirror = new module.FileTranscriptMirror(dir, () => {}, deriver);
    await assert.rejects(
      () => mirror.prepareCheckpoint({}, "agent1", { turns: [] }, {}),
      error => error instanceof Error
        && error.name === "TranscriptJournalCorruptionError"
        && error.message === "transcript checkpoint must recover before preparing",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(outdir, { recursive: true, force: true });
  }
});

test("journal recover then prepare succeeds for a first turn", async () => {
  const { module, outdir } = await loadMirror();
  const dir = await mkdtemp(path.join(os.tmpdir(), "transcript-recover-ok-"));
  try {
    const deriver = {
      initial: async () => [],
      derive: async () => ({ occurrences: [] }),
    };
    const mirror = new module.FileTranscriptMirror(dir, () => {}, deriver);
    await mirror.recover({}, "agent1", { turns: [] }, {});
    await mirror.prepareCheckpoint({}, "agent1", { turns: [new Uint8Array([1])] }, {});
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(outdir, { recursive: true, force: true });
  }
});

test("turn-run-shell recovers the journal before preparing checkpoints", async () => {
  const source = await readFile(path.join(repoRoot, "source/host/runner/turn-run-shell.ts"), "utf8");
  assert.match(source, /settle\.noteBaseState\(/);
  assert.match(source, /settle\.recoverTranscript\(/);
});
