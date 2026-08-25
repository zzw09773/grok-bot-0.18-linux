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
