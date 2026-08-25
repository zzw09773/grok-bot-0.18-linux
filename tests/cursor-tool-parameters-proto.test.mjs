import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { build } from "esbuild";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadConverters() {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "grok-cursor-tool-proto-"));
  const output = path.join(temporary, "converters.mjs");
  await build({
    entryPoints: [path.join(repoRoot, "source/packages/chat-inference-proto/converters.ts")],
    outfile: output,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
  });
  const module = await import(`${pathToFileURL(output).href}?${Date.now()}`);
  return { module, dispose: () => rm(temporary, { recursive: true, force: true }) };
}

function streamRequest(module, tools) {
  return module.buildStreamRequest({
    messages: [{ role: "user", content: "hello" }],
    requestedModel: { modelId: "grok-4.5", maxMode: false, parameters: [] },
    tools,
  });
}

test("Cursor proto encoding does not throw when a tool omits parameters", async () => {
  const loaded = await loadConverters();
  try {
    const request = streamRequest(loaded.module, [{
      name: "CloudAgent",
      description: "Manage Cursor cloud agents",
    }]);
    assert.equal(request.tools.length, 1);
    assert.equal(request.tools[0].name, "CloudAgent");
    assert.deepEqual(request.tools[0].parameters.toJson(), {
      type: "object",
      properties: {},
    });
  } finally {
    await loaded.dispose();
  }
});

test("Cursor proto encoding unwraps AI SDK jsonSchema wrappers", async () => {
  const loaded = await loadConverters();
  try {
    const request = streamRequest(loaded.module, [{
      name: "SendMessage",
      description: "Send a message",
      parameters: {
        jsonSchema: {
          type: "object",
          properties: { text: { type: "string" } },
          required: ["text"],
        },
      },
    }]);
    assert.deepEqual(request.tools[0].parameters.toJson(), {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    });
  } finally {
    await loaded.dispose();
  }
});

test("Cursor proto encoding accepts browser-style schema when parameters is missing", async () => {
  const loaded = await loadConverters();
  try {
    const request = streamRequest(loaded.module, [{
      name: "browser_navigate",
      description: "Navigate the box browser",
      schema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
    }]);
    assert.deepEqual(request.tools[0].parameters.toJson(), {
      type: "object",
      properties: { url: { type: "string" } },
      required: ["url"],
    });
  } finally {
    await loaded.dispose();
  }
});
