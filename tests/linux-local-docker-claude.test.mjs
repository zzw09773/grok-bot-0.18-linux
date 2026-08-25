import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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

test("local docker claude mounts follow the symlink to /usr/local/bin/claude", async () => {
  const { localClaudeCliDockerArgs, LOCAL_DOCKER_CLAUDE_BIN } = await loadTs(
    "source/electron-main/box/local-inference-cli-mounts.ts",
  );
  const args = localClaudeCliDockerArgs(
    "/home/user/.local/bin/claude",
    () => "/home/user/.local/share/claude/versions/2.1.242",
  );
  assert.equal(LOCAL_DOCKER_CLAUDE_BIN, "/usr/local/bin/claude");
  assert.deepEqual(args.mounts, [
    "--mount",
    "type=bind,src=/home/user/.local/share/claude/versions/2.1.242,dst=/usr/local/bin/claude,readonly",
  ]);
  assert.deepEqual(args.env, ["--env", "CLAUDE_CODE_PATH=/usr/local/bin/claude"]);
});

test("local docker claude mounts are empty when the CLI is missing", async () => {
  const { localClaudeCliDockerArgs } = await loadTs("source/electron-main/box/local-inference-cli-mounts.ts");
  assert.deepEqual(localClaudeCliDockerArgs(null, () => { throw new Error("should not resolve"); }), {
    mounts: [],
    env: [],
  });
});

test("local docker connector uses claude CLI mounts and bumps schema", async () => {
  const source = await readFile(path.join(repoRoot, "source/electron-main/box/local-docker-host-connector.ts"), "utf8");
  assert.match(source, /localClaudeCliDockerArgs/);
  assert.match(source, /LOCAL_DOCKER_SCHEMA_VERSION = "7"/);
});
