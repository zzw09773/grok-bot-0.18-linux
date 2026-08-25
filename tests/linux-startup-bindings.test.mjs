import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadProductionBindings() {
  const outdir = await mkdtemp(path.join(os.tmpdir(), "linux-startup-bindings-"));
  const outfile = path.join(outdir, "production-binding-providers.mjs");
  try {
    await build({
      absWorkingDir: repoRoot,
      entryPoints: ["source/electron-main/production-binding-providers.ts"],
      outfile,
      bundle: true,
      format: "esm",
      platform: "node",
      packages: "external",
    });
    return {
      module: await import(pathToFileURL(outfile).href),
      outdir,
    };
  } catch (error) {
    await rm(outdir, { recursive: true, force: true });
    throw error;
  }
}

function baseApp() {
  return {
    isPackaged: false,
    setPath() {},
    getPath() {
      return "/tmp";
    },
    relaunch() {},
    exit() {},
  };
}

function dialog() {
  return {
    showMessageBox: async () => ({ response: 1 }),
  };
}

test("non-darwin missing Applications-folder methods do not throw", async () => {
  const loaded = await loadProductionBindings();
  try {
    const { createProductionStartupBinding } = loaded.module;
    assert.doesNotThrow(() =>
      createProductionStartupBinding({
        app: baseApp(),
        dialog: dialog(),
        platform: "linux",
      }),
    );
    const binding = createProductionStartupBinding({
      app: baseApp(),
      dialog: dialog(),
      platform: "win32",
    });
    assert.equal(typeof binding.runMoveCheck, "function");
  } finally {
    await rm(loaded.outdir, { recursive: true, force: true });
  }
});

test("darwin still requires Applications-folder methods", async () => {
  const loaded = await loadProductionBindings();
  try {
    const { createProductionStartupBinding } = loaded.module;
    assert.throws(
      () =>
        createProductionStartupBinding({
          app: baseApp(),
          dialog: dialog(),
          platform: "darwin",
        }),
      /isInApplicationsFolder/,
    );
  } finally {
    await rm(loaded.outdir, { recursive: true, force: true });
  }
});
