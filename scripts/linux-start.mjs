import { homedir } from "node:os";
import path from "node:path";
import { access, readFile } from "node:fs/promises";
import { linuxStageDir, repoRoot } from "./lib/config.mjs";
import { spawnProcess } from "./lib/process.mjs";

const display = process.env.DISPLAY || process.env.WAYLAND_DISPLAY;
if (!display) {
  console.error("linux:start requires a graphical session (DISPLAY or WAYLAND_DISPLAY).");
  process.exit(2);
}

const treeSitterAddons = [
  "dist/deps/tree-sitter/build/Release/tree_sitter_runtime_binding.node",
  "dist/deps/tree-sitter-bash/build/Release/tree_sitter_bash_binding.node",
];
await access(path.join(linuxStageDir, "dist/electron-main/main.cjs"));
await access(path.join(linuxStageDir, "dist/renderer/index.html"));
for (const relative of treeSitterAddons) {
  const target = path.join(linuxStageDir, relative);
  await access(target);
  const bytes = await readFile(target);
  if (bytes.length < 4 || bytes[0] !== 0x7f || bytes[1] !== 0x45 || bytes[2] !== 0x4c || bytes[3] !== 0x46) {
    throw new Error(`Linux stage is missing ELF ${relative}`);
  }
}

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
child.on("error", (error) => {
  console.error(error.message);
  process.exit(1);
});
child.on("exit", (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});
