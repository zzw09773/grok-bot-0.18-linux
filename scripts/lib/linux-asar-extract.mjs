import { access, mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { cachedLinuxAsar, upstreamAsarSha256 } from "./config.mjs";
import { capture, run } from "./process.mjs";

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

function isInnerImage(file) {
  const name = path.basename(file);
  return name.endsWith(".hfs") || name.endsWith(".dmg") || name === "4.hfs";
}

export function sevenZExtractCandidates() {
  const candidates = [];
  const seen = new Set();
  const push = (value) => {
    if (!value || seen.has(value)) return;
    seen.add(value);
    candidates.push(value);
  };
  const configuredZ = process.env.GROK_BOT_7Z?.trim();
  if (configuredZ) push(configuredZ);
  else {
    push("7z");
    push("7za");
  }
  const configuredZz = process.env.GROK_BOT_7ZZ?.trim();
  if (configuredZz) push(configuredZz);
  else push("7zz");
  return candidates;
}

async function resolveExtractor(candidate) {
  if (candidate.includes("/") || candidate.includes("\\")) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      return "";
    }
  }
  try {
    return await capture("/bin/sh", ["-lc", `command -v ${JSON.stringify(candidate)}`]);
  } catch {
    return "";
  }
}

export async function resolveSevenZ() {
  const configured = process.env.GROK_BOT_7Z?.trim();
  if (configured) return configured;
  let found = "";
  try {
    found = await capture("/bin/sh", ["-lc", "command -v 7z || command -v 7za"]);
  } catch {
    found = "";
  }
  if (!found) throw new Error("7z or 7za is required on PATH to extract the Linux bootstrap DMG");
  return found;
}

export async function findAsar(root) {
  const matches = (await walk(root)).filter((file) => path.basename(file) === "app.asar");
  if (matches.length === 1) return matches[0];
  const preferred = matches.filter((file) => file.includes(path.join("Contents", "Resources", "app.asar")));
  if (preferred.length === 1) return preferred[0];
  if (matches.length === 0) throw new Error(`app.asar not found under ${root}`);
  throw new Error(`Multiple app.asar files under ${root}`);
}

async function extractWith(sevenZ, dmgPath, workDir) {
  await mkdir(workDir, { recursive: true });
  await run(sevenZ, ["x", dmgPath, `-o${workDir}`, "-y"]);
  const direct = await findAsar(workDir).catch(() => null);
  if (direct) return direct;

  const innerDir = path.join(workDir, "inner");
  const innerImages = (await walk(workDir)).filter(isInnerImage);
  for (const image of innerImages) {
    await run(sevenZ, ["x", image, `-o${innerDir}`, "-y"]);
  }
  return findAsar(workDir).catch(() => null);
}

export function asarExtractFailureMessage(dmgPath) {
  return (
    `Failed to extract app.asar from ${dmgPath}. ` +
    "This is an APFS DMG; p7zip 16.02 cannot open this UDIF/APFS image. " +
    `Place the checksum-pinned asar SHA ${upstreamAsarSha256} at .cache/linux/app.asar ` +
    `(${cachedLinuxAsar}) as the supported workaround.`
  );
}

export async function extractAsarFromDmg(dmgPath, workDir) {
  const tried = new Set();
  for (const [index, candidate] of sevenZExtractCandidates().entries()) {
    const binary = await resolveExtractor(candidate);
    if (!binary || tried.has(binary)) continue;
    tried.add(binary);
    const attemptDir = path.join(workDir, `attempt-${index + 1}`);
    try {
      const asar = await extractWith(binary, dmgPath, attemptDir);
      if (asar) return asar;
    } catch {
      // p7zip 16.02 cannot open this UDIF/APFS DMG; try 7zz next.
    }
  }
  throw new Error(asarExtractFailureMessage(dmgPath));
}
