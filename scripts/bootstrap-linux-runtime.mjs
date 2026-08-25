import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { access, copyFile, mkdir, rename, rm, stat } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import path from "node:path";
import { fileURLToPath } from "node:url";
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
  let extracted;
  try {
    extracted = await extractAsarFromDmg(dmg, work);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (detail.includes("APFS") && detail.includes(upstreamAsarSha256) && detail.includes(".cache/linux/app.asar")) {
      throw error;
    }
    throw new Error(
      `${detail} This is an APFS DMG; p7zip 16.02 cannot open this UDIF/APFS image. ` +
      `Place the checksum-pinned asar SHA ${upstreamAsarSha256} at .cache/linux/app.asar as the supported workaround.`,
    );
  }
  if (await sha256File(extracted) !== upstreamAsarSha256) {
    throw new Error(`Upstream app.asar checksum mismatch: expected ${upstreamAsarSha256}`);
  }
  await mkdir(path.dirname(cachedLinuxAsar), { recursive: true });
  await copyFile(extracted, cachedLinuxAsar);
  return hydrateSourcePayloadFromAsar(cachedLinuxAsar);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const result = await bootstrapLinuxRuntime();
  console.log(`Linux runtime ready: ${result.destination} (${result.sha256})`);
}
