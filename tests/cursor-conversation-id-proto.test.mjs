import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { build } from "esbuild";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function load(stdin, outfileName) {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "grok-cursor-conversation-id-"));
  const output = path.join(temporary, outfileName);
  await build({
    stdin: {
      contents: stdin,
      resolveDir: repoRoot,
      sourcefile: "tests/cursor-conversation-id-proto.entry.ts",
      loader: "ts",
    },
    outfile: output,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
  });
  const module = await import(`${pathToFileURL(output).href}?${Date.now()}`);
  return { module, dispose: () => rm(temporary, { recursive: true, force: true }) };
}

test("Cursor proto stream sends the agent conversation id", async () => {
  const loaded = await load(`
    export { conversationIdKey as protoConversationIdKey, createProtoSessionProvider } from "./source/packages/chat-inference-proto/client.ts";
    export { conversationIdKey as agentConversationIdKey } from "./source/packages/agent/utils/request-id.ts";
    export { createContext } from "./source/packages/context/core.ts";
  `, "conversation-id.mjs");
  try {
    assert.equal(
      loaded.module.protoConversationIdKey.symbol,
      loaded.module.agentConversationIdKey.symbol,
      "proto client and agent runner must share one conversationId context key",
    );
    let captured;
    const client = {
      stream: async function* (request) {
        captured = request;
      },
    };
    const session = loaded.module.createProtoSessionProvider(client, {
      modelId: "grok-4.5",
      maxMode: false,
      parameters: [],
    }).getSession();
    const ctx = loaded.module.createContext().with(
      loaded.module.agentConversationIdKey,
      "7f43bed1-6d51-4442-aa8d-374d1e3326c5",
    );
    const result = session.getExecutor().stream(ctx, "invocation-1", [], { acceptedUnadvertisedToolNames: [] });
    for await (const _part of result.fullStream) {
      // drain
    }
    assert.equal(captured?.conversationId, "7f43bed1-6d51-4442-aa8d-374d1e3326c5");
  } finally {
    await loaded.dispose();
  }
});

test("backend ConnectError without details does not crash classification", async () => {
  const loaded = await load(
    `export { findBackendConnectError, formatAgentRunError } from "./source/host/extensions/transcript/agent-run-error.ts";`,
    "agent-run-error.mjs",
  );
  try {
    const error = new Error("conversation_id is required");
    error.findDetails = () => {
      throw new TypeError("Cannot use 'in' operator to search for 'typeName' in undefined");
    };
    const found = loaded.module.findBackendConnectError(error, false);
    assert.equal(found, error);
    assert.equal(loaded.module.formatAgentRunError(error), "conversation_id is required");
  } finally {
    await loaded.dispose();
  }
});
