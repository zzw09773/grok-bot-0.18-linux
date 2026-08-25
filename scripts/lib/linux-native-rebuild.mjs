import { createWriteStream } from "node:fs";
import { access, cp, mkdir, readFile, readdir, rename, rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import path from "node:path";

import { stageNodeTreeSitterRuntime } from "../build-tree-sitter-node.mjs";
import { cachedLinuxDir, repoRoot, sourceAppDir } from "./config.mjs";
import { assertNoMachO, isMachO } from "./linux-native-guard.mjs";
import { capture, run } from "./process.mjs";

const electronVersion = "42.1.0";
const electronAbi = "146";
const electronNodeVersion = "24.15.0";
const headersUrl = `https://artifacts.electronjs.org/headers/dist/v${electronVersion}/node-v${electronVersion}-headers.tar.gz`;
const abiPattern = new RegExp(`#define NODE_MODULE_VERSION ${electronAbi}\\b`);
const electronTreeSitterAddons = [
  ["tree-sitter", "tree_sitter_runtime_binding.node"],
  ["tree-sitter-bash", "tree_sitter_bash_binding.node"],
];

async function exists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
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

async function readNodeVersionHeader(headersDir) {
  return readFile(path.join(headersDir, "node_version.h"), "utf8").catch(
    async () => readFile(path.join(headersDir, "include", "node", "node_version.h"), "utf8"),
  );
}

async function headersDeclareAbi(headersDir) {
  try {
    return abiPattern.test(await readNodeVersionHeader(headersDir));
  } catch {
    return false;
  }
}

function includeRootFromHeaderFile(file) {
  const includeNodeHeader = path.join("include", "node", "node_version.h");
  if (file.endsWith(includeNodeHeader) || file.replaceAll("\\", "/").endsWith("include/node/node_version.h")) {
    return path.dirname(path.dirname(path.dirname(file)));
  }
  return path.dirname(file);
}

async function findAbiHeadersRoot(root) {
  for (const file of await walk(root)) {
    if (path.basename(file) !== "node_version.h") continue;
    const text = await readFile(file, "utf8");
    if (!abiPattern.test(text)) continue;
    return includeRootFromHeaderFile(file);
  }
  return null;
}

async function downloadHeadersArchive(archive) {
  await mkdir(path.dirname(archive), { recursive: true });
  const response = await fetch(headersUrl, { redirect: "follow" });
  if (!response.ok || response.body == null) throw new Error(`Download failed: HTTP ${response.status} for ${headersUrl}`);
  const partial = `${archive}.partial`;
  await rm(partial, { force: true });
  await pipeline(Readable.fromWeb(response.body), createWriteStream(partial, { mode: 0o600 }));
  await rename(partial, archive);
}

async function unpackHeadersArchive(archive, unpacked) {
  await rm(unpacked, { recursive: true, force: true });
  await mkdir(unpacked, { recursive: true });
  await run("tar", ["-xzf", archive, "-C", unpacked]);
}

export async function resolveElectronHeadersDir() {
  const configured = process.env.ELECTRON_HEADERS_DIR?.trim();
  if (configured) {
    if (!(await headersDeclareAbi(configured))) {
      throw new Error(`ELECTRON_HEADERS_DIR=${configured} does not declare NODE_MODULE_VERSION ${electronAbi}`);
    }
    return configured;
  }

  const electronDist = path.join(repoRoot, "node_modules", "electron", "dist");
  const fromElectronDist = await findAbiHeadersRoot(electronDist);
  if (fromElectronDist) return fromElectronDist;

  const headersCache = path.join(cachedLinuxDir, "electron-headers");
  const archive = path.join(headersCache, `node-v${electronVersion}-headers.tar.gz`);
  const unpacked = path.join(headersCache, "unpacked");
  const cached = await findAbiHeadersRoot(unpacked);
  if (cached) return cached;
  if (!(await exists(archive))) await downloadHeadersArchive(archive);
  await unpackHeadersArchive(archive, unpacked);
  const downloaded = await findAbiHeadersRoot(unpacked);
  if (!downloaded) {
    throw new Error(`Unpacked Electron ${electronVersion} headers at ${unpacked} do not declare NODE_MODULE_VERSION ${electronAbi}`);
  }
  return downloaded;
}

function electronGypEnv(headersDir) {
  return {
    ...process.env,
    ELECTRON_HEADERS_DIR: headersDir,
    npm_config_runtime: "electron",
    npm_config_target: electronVersion,
    npm_config_disturl: "https://artifacts.electronjs.org/headers/dist",
  };
}

function npmCommand() {
  return process.platform === "win32" ? "npm.cmd" : "npm";
}

function gypCommand() {
  return process.platform === "win32"
    ? path.join(repoRoot, "node_modules", ".bin", "node-gyp.cmd")
    : path.join(repoRoot, "node_modules", ".bin", "node-gyp");
}

async function copyLinuxNodeAddon(source, destination) {
  await access(source);
  await assertNoMachO(path.dirname(source));
  await mkdir(path.dirname(destination), { recursive: true });
  await cp(source, destination);
  await assertNoMachO(path.dirname(destination));
}

async function rebuildElectronTreeSitter(headersDir, stageRoot) {
  await run(process.execPath, [path.join(repoRoot, "scripts", "build-tree-sitter-electron.mjs")], {
    cwd: repoRoot,
    env: electronGypEnv(headersDir),
  });
  for (const [packageName, binary] of electronTreeSitterAddons) {
    await copyLinuxNodeAddon(
      path.join(repoRoot, "node_modules", packageName, "build", "Release", binary),
      path.join(stageRoot, "dist", "deps", packageName, "build", "Release", binary),
    );
  }
}

async function betterSqlite3Version(stageRoot) {
  const candidates = [
    path.join(stageRoot, "dist", "deps", "better-sqlite3", "package.json"),
    path.join(sourceAppDir, "dist", "deps", "better-sqlite3", "package.json"),
  ];
  for (const manifest of candidates) {
    let source;
    try {
      source = await readFile(manifest, "utf8");
    } catch (error) {
      if (error && error.code === "ENOENT") continue;
      throw error;
    }
    const version = JSON.parse(source).version;
    if (typeof version === "string" && version.trim().length > 0) return version.trim();
  }
  throw new Error("The asar lacked dist/deps/better-sqlite3; cannot rebuild better-sqlite3 without a version");
}

async function rebuildBetterSqlite3(headersDir, stageRoot) {
  const version = await betterSqlite3Version(stageRoot);
  const srcRoot = path.join(cachedLinuxDir, "better-sqlite3-src");
  await rm(srcRoot, { recursive: true, force: true });
  await mkdir(srcRoot, { recursive: true });
  const packed = await capture(npmCommand(), ["pack", `better-sqlite3@${version}`, "--pack-destination", srcRoot], {
    cwd: srcRoot,
  });
  const tarballName = packed.split(/\r?\n/).filter(Boolean).at(-1);
  if (!tarballName) throw new Error(`npm pack did not produce a tarball for better-sqlite3@${version}`);
  const tarball = path.join(srcRoot, path.basename(tarballName));
  await run(npmCommand(), ["install", tarball, "--prefix", srcRoot, "--ignore-scripts", "--no-save"], {
    cwd: srcRoot,
  });
  const packageRoot = path.join(srcRoot, "node_modules", "better-sqlite3");
  await run(gypCommand(), ["rebuild", "--directory", packageRoot, "--release", "--nodedir", headersDir, "--jobs", "max"], {
    cwd: repoRoot,
    env: electronGypEnv(headersDir),
  });
  await copyLinuxNodeAddon(
    path.join(packageRoot, "build", "Release", "better_sqlite3.node"),
    path.join(stageRoot, "dist", "deps", "better-sqlite3", "build", "Release", "better_sqlite3.node"),
  );
}

const stagedJsPattern = /\.(?:js|cjs|mjs)$/;

export async function stageUsesBetterSqlite3(stageRoot) {
  const skipRoot = path.join(stageRoot, "dist", "deps", "better-sqlite3");
  for (const file of await walk(stageRoot)) {
    if (!stagedJsPattern.test(file)) continue;
    if (file === skipRoot || file.startsWith(`${skipRoot}${path.sep}`)) continue;
    const source = await readFile(file, "utf8");
    if (source.includes("better-sqlite3")) return true;
  }
  return false;
}

async function deleteMachONodeAddons(stageRoot) {
  for (const file of await walk(stageRoot)) {
    if (!file.endsWith(".node")) continue;
    if (isMachO(await readFile(file))) await rm(file);
  }
}

export async function rebuildLinuxElectronNatives({ stageRoot }) {
  if (typeof stageRoot !== "string" || stageRoot.length === 0) throw new TypeError("stageRoot is required");
  const headersDir = await resolveElectronHeadersDir();
  await rebuildElectronTreeSitter(headersDir, stageRoot);
  if (await stageUsesBetterSqlite3(stageRoot)) {
    await rebuildBetterSqlite3(headersDir, stageRoot);
  }
  await stageNodeTreeSitterRuntime(stageRoot);
  await deleteMachONodeAddons(stageRoot);
  await assertNoMachO(stageRoot);
  return { headersDir, stageRoot };
}
