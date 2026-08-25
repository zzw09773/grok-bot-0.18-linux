import { access, cp, mkdir, mkdtemp, readFile, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { overlayCleanDistribution } from "./lib/clean-build.mjs";
import { linuxCleanBuildDir, linuxStageDir, sourceAppDir } from "./lib/config.mjs";
import { assertNoMachO } from "./lib/linux-native-guard.mjs";
import { rebuildLinuxElectronNatives } from "./lib/linux-native-rebuild.mjs";
import { applyOriginalRendererRouterPatch } from "./lib/router-renderer-patch.mjs";

export const linuxTreeSitterAddonRelatives = Object.freeze([
  "dist/deps/tree-sitter/build/Release/tree_sitter_runtime_binding.node",
  "dist/deps/tree-sitter-bash/build/Release/tree_sitter_bash_binding.node",
]);

async function exists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

function isElf(bytes) {
  return bytes.length >= 4 && bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46;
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

async function deleteStagedDarwinNatives(stageRoot) {
  for (const file of await walk(path.join(stageRoot, "dist", "deps"))) {
    if (file.endsWith(".node")) await rm(file, { force: true });
  }
  await rm(path.join(stageRoot, "dist", "native"), { recursive: true, force: true });
}

export async function assertLinuxStageReady(stageRoot = linuxStageDir) {
  const required = [
    "dist/electron-main/main.cjs",
    "dist/renderer/index.html",
    ...linuxTreeSitterAddonRelatives,
  ];
  for (const relative of required) {
    if (!(await exists(path.join(stageRoot, relative)))) {
      throw new Error(`Linux stage is missing ${relative}`);
    }
  }
  for (const relative of linuxTreeSitterAddonRelatives) {
    const bytes = await readFile(path.join(stageRoot, relative));
    if (!isElf(bytes)) throw new Error(`Linux stage is missing ELF ${relative}`);
  }
}

async function publishLinuxStage(stagingDir) {
  try {
    await rename(stagingDir, linuxStageDir);
    return;
  } catch (error) {
    if (error?.code !== "ENOTEMPTY" && error?.code !== "EEXIST") throw error;
  }
  const previous = `${linuxStageDir}.previous`;
  await rm(previous, { recursive: true, force: true });
  await rename(linuxStageDir, previous);
  try {
    await rename(stagingDir, linuxStageDir);
  } catch (error) {
    try { await rename(previous, linuxStageDir); } catch { /* keep the original error */ }
    throw error;
  }
  await rm(previous, { recursive: true, force: true });
}

export async function stageLinuxApp() {
  if (!(await exists(path.join(sourceAppDir, "dist", "renderer", "index.html")))) {
    throw new Error("Run npm run linux:bootstrap first.");
  }
  const { buildFidelityDistribution, overlayAuditMetadata } = await import("./clean-build.mjs");
  await mkdir(path.dirname(linuxStageDir), { recursive: true });
  const stagingDir = await mkdtemp(path.join(path.dirname(linuxStageDir), "linux-staging-"));
  try {
    await cp(sourceAppDir, stagingDir, { recursive: true, dereference: false, preserveTimestamps: true });
    await deleteStagedDarwinNatives(stagingDir);
    const clean = await buildFidelityDistribution({ outputRoot: linuxCleanBuildDir });
    await overlayCleanDistribution(clean.outputRoot, {
      stageRoot: stagingDir,
      composition: clean.buildManifest.runtimeComposition,
    });
    await applyOriginalRendererRouterPatch({ stageRoot: stagingDir });
    await overlayAuditMetadata(clean, { stageRoot: stagingDir });
    await rebuildLinuxElectronNatives({ stageRoot: stagingDir });
    await assertNoMachO(stagingDir);
    await assertLinuxStageReady(stagingDir);
    await publishLinuxStage(stagingDir);
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true });
    throw error;
  }
  return linuxStageDir;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const staged = await stageLinuxApp();
  console.log(`Linux stage ready: ${staged}`);
}
