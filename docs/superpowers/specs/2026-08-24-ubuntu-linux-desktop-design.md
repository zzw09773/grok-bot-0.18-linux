# Ubuntu Linux desktop port (v1)

Date: 2026-08-24
Status: draft for user review
Target machine: Ubuntu 22.04.5 LTS, x86_64, Docker Engine present, Claude Code 2.1.x signed in

This is an unofficial reconstruction port. It is not an official Anysphere/Cursor/xAI Linux product.

## Goal

On this Ubuntu x86_64 machine, `npm run linux:start` opens a desktop window that uses the checksum-pinned Grok Bot 0.18.0 renderer and the reconstructed TypeScript runtimes, with the inference router defaulting to the local Claude Code login, and a user can send one chat turn and get a reply.

## Success criteria (v1 gate)

All of the following must pass on Ubuntu x86_64 with a graphical session (`DISPLAY` or Wayland):

1. `npm run linux:bootstrap` obtains the pinned 0.18.0 `app.asar`, verifies SHA-256 `6665408168466f9cacc6087e917890c17f59d2e2e9c2404a5c4a59ad79c1de58`, and hydrates the renderer payload used by the Linux stage.
2. `npm run linux:build` compiles reconstructed `electron-main`, `electron-preload`, `host`, `node-agent-coordinator`, and related workers from `source/`; rebuilds Linux Electron ABI natives; and stages `.build/linux` without copying any Darwin Mach-O `.node` or the official `.app` shell.
3. `npm run linux:start` launches `electron@42.1.0` against that staged tree and shows a visible window whose UI is the official 0.18 renderer (not the partial `frontend/` reconstruction).
4. Settings → Router lists Claude Code, treats it as the default provider, and reports local CLI installed + authenticated when `~/.local/bin/claude` and `~/.claude/.credentials.json` exist (already true on the target machine).
5. Sending one user message in a new conversation yields a completed Claude Code reply (streaming if the existing router already streams; at minimum a non-empty assistant turn).
6. Existing `npm test` still passes. Darwin-only packaging tests remain Darwin-only.

## Non-goals (v1)

- AppImage, `.deb`, `.rpm`, or any double-click installer.
- Making Cursor, Codex, or OpenRouter a v1 acceptance gate. The Router UI may still list them.
- Official updater, Squirrel, 1Password CLI integration, `sand-webauthn-signer`, Darwin seatbelt helper, codesign, `ditto`, `plutil`, `xattr`, `.app` bundles.
- Pixel-identical macOS traffic-light chrome.
- Changing or weakening the existing macOS bootstrap/package/verify path.
- Using recovered `frontend/` as the packaged UI.
- Claiming affiliation with Anysphere, Cursor, xAI, or SpaceX.

Local Docker sandbox is a stretch goal: implement the existing toggle if it already works on Linux Docker Engine, but do not block v1 if it fails.

## Key decisions

1. **Linux Electron from npm, not the official `.app`.** Official 0.18.0 shipped Darwin arm64 and Windows x64 only. The Mach-O Electron Framework cannot run on Ubuntu. Use `electron@42.1.0` (already pinned) as the Linux shell. ABI target remains Electron 42 / NODE_MODULE_VERSION 146.
2. **Keep the official renderer.** Packaged UI stays the checksum-pinned `dist/renderer` extracted from the public 0.18.0 `app.asar`. The readable `frontend/` tree stays a design workspace and is not the Linux UI.
3. **Compile reconstructed runtimes.** `electron-main`, preload, host, coordinator, box-exec-daemon, and local-exec-daemon come from `source/`, same as the Mac reconstruction intent.
4. **Default router provider is `claude-code`.** The target machine has Claude Code installed at `~/.local/bin/claude` and credentials at `~/.claude/.credentials.json`. Existing resolver in `source/shared/node/inference-router-local.ts` already looks there.
5. **Parallel toolchain.** Add Linux scripts and npm scripts. Do not replace `scripts/package-macos.mjs`, `scripts/bootstrap-runtime.mjs`, or Darwin `SYSTEM_TOOLS`.
6. **Dev launch, not a distro package.** v1 deliverable is a staged tree plus npm scripts, not an installer.
7. **Asar-shaped stage.** Linux launch uses an asar (or an equivalent `resources/app.asar` layout) so preload/renderer/main paths match production, not a loose Vite dev server.

## Architecture

```text
electron@42.1.0 (Linux x64 from npm)
        │
        │ resources/app.asar + app.asar.unpacked
        ▼
reconstructed main.cjs
        │
        ├── preload (reconstructed)
        ├── official dist/renderer (pinned)
        ├── host + coordinator (reconstructed)
        └── inference router ── default ──► local Claude Code CLI
```

Staging root: `.build/linux/` (gitignored). Suggested layout:

```text
.build/linux/
  package.json          # main: dist/electron-main/main.cjs
  dist/                 # compiled reconstructed runtimes + pinned renderer
  node_modules/.bin → not used at runtime
```

Launch command uses the npm `electron` binary:

```text
electron .build/linux
```

with env:

- Match the reconstructed Mac package env for updater/telemetry: `SAND_DISABLE_UPDATES=1`, Sentry/telemetry off.
- Set `SAND_PACKAGED=1` if unpacked native paths in reconstructed loaders require it; otherwise leave it unset. Decide from the existing `SAND_PACKAGED` readers during implementation and keep one consistent choice in `linux-start.mjs`.
- `SAND_DISABLE_UPDATES=1`
- `SAND_DISABLE_SENTRY=1` and telemetry off, same as reconstructed Mac packages.
- Linux Chromium flags as already present in `source/electron-main/main.ts` (`no-sandbox` / `disable-gpu` if those are the existing production flags). Do not add extra flags unless launch fails.

Window chrome uses the existing non-Darwin branch in `source/electron-main/window-chrome.ts` (`frame: false`, `titleBarStyle: "default"`). If the frameless window is unusable on Ubuntu (no drag region), v1 may switch the Linux branch to `frame: true` without changing Darwin/Win32.

## Bootstrap on Linux

Current Mac bootstrap mounts the DMG with `hdiutil` and copies `Grok Bot.app`. Linux cannot do that.

New script: `scripts/bootstrap-linux-runtime.mjs`

Steps:

1. Resolve the pinned DMG:
   - Prefer `research-archives/original/0.18.0/macos-arm64/Grok_Bot_0.18.0.dmg` after Git LFS materialization.
   - Else download `https://downloads.cursor.com/grokbot/stable/darwin-arm64/0.18.0/Grok_Bot_0.18.0.dmg` into `.cache/downloads/`, same URL and SHA-256 as `scripts/lib/config.mjs`.
2. Verify DMG SHA-256 `a253ccd8aab01e083f9812a0264354c5034d8ba7f0610bbb557e82ae77d203eb`.
3. Extract `app.asar` without `hdiutil`. First attempt: `7z` (present on the target machine). Accept any extract layout that yields the asar. If 7z cannot read the DMG, fail with a message that names the missing tool/error; do not silently skip checksums.
4. Verify extracted `app.asar` SHA-256 `6665408168466f9cacc6087e917890c17f59d2e2e9c2404a5c4a59ad79c1de58`.
5. Hydrate renderer and any JS `dist/` files the Linux build needs, reusing `hydrateSourcePayloadFromRuntime` if it can be parameterized off a synthetic runtime root; otherwise extract `dist/renderer/**` (and required sibling JS listed by current hydration: `dist/electron-main/main.cjs`, `dist/host/host-main.cjs`, `dist/renderer/index.html`) into ignored `src/app/dist/`.
6. Do **not** copy `Contents/MacOS/Grok Bot`, Electron Framework, or Darwin `.node` files into the Linux stage.

Cache under `.cache/linux/` so bootstrap is incremental.

If DMG extract is impossible in this environment, a documented fallback is the preserved Windows NSIS installer (`research-archives/original/0.18.0/windows-x64/Grok_Bot_0.18.0_Setup.exe`). Use it only to obtain JS `app.asar`; still verify the Mac asar hash if the files are byte-identical, and refuse to proceed if they are not. Do not copy Windows PE natives.

## Native modules

Linux must rebuild, not reuse Darwin binaries.

Required rebuilds:

- `tree-sitter` and `tree-sitter-bash` for Electron 42 (existing `scripts/build-tree-sitter-electron.mjs` already keys the output on `process.platform`).
- `better-sqlite3` for Electron ABI 146, placed where `scripts/lib/build-asar.mjs` / host loaders expect `dist/deps/better-sqlite3/build/Release/better_sqlite3.node`.

Skip or fail-open (do not copy Darwin binaries):

- `dist/native/sand-webauthn-signer` — Linux is not in `source/shared/webauthn-proxy-availability.ts`.
- `cursor-proclist` — already null-safe in `source/electron-main/process-metrics/native-scan.ts`.
- 1Password Darwin launcher.
- Darwin seatbelt helper.

A Linux stage that contains `*.node` with Mach-O magic is a release-blocking defect. The build must refuse to pack Darwin natives.

## Settings and Claude Code

- Default `SandInferenceProvider` for a fresh Linux profile is `"claude-code"`. Darwin/Windows defaults stay `"cursor"`.
- Detection remains `resolveClaudeCodeCliPath()` + `~/.claude/.credentials.json`.
- Do not log or print credential file contents.
- Claude Code execution stays `queryClaude` via `@anthropic-ai/claude-agent-sdk` with `pathToClaudeCodeExecutable` from the resolver (`source/host/extensions/inference/provider-session.ts`).
- Electron's `PATH` on Linux often omits `~/.local/bin`. The launch script must prepend `~/.local/bin` (and the resolved Claude directory) to `PATH` so the already-preferred `join(home, ".local", "bin", "claude")` is not the only reason it works.

## Error handling

| Condition | Behavior |
|---|---|
| No graphical session | `linux:start` exits non-zero with a message that `DISPLAY`/`WAYLAND_DISPLAY` is missing. |
| DMG checksum mismatch | Bootstrap deletes the bad file and exits non-zero. |
| `app.asar` checksum mismatch | Bootstrap exits non-zero; do not hydrate. |
| Native rebuild fails | `linux:build` exits non-zero; do not stage a half Darwin tree. |
| Claude CLI missing | Window still opens; Router shows Claude Code not installed; chat turn surfaces the existing error string. |
| Claude CLI present but not signed in | Window opens; Router shows unauthenticated. |
| Chromium sandbox crash | Only then add the minimum flag already used by reconstructed main; do not start with a pile of workarounds. |

## Testing

Add Node tests that do not require a display:

- Linux bootstrap refuses Darwin `SYSTEM_TOOLS` (`hdiutil`, `codesign`, `ditto`, `plutil`).
- Default provider is `claude-code` when `process.platform === "linux"`.
- Staging scanner rejects Mach-O `.node` files.
- Existing router tests still expect the four provider ids.

Display-dependent smoke (`linux:start` opens a window and a chat turn completes) is a manual/acceptance command on the Ubuntu machine, recorded in README. Do not gate `npm test` on a display.

`scripts/native-e2e-check.mjs` already skips packaged launch off Darwin; leave that behavior.

## Files expected to be added or changed

Add:

- `scripts/bootstrap-linux-runtime.mjs`
- `scripts/linux-stage.mjs` (compile runtimes, rebuild Linux natives, apply the Router settings renderer patch, stage `.build/linux`; no codesign)
- `scripts/linux-start.mjs` (spawn npm `electron` against `.build/linux`)
- `tests/linux-stage.test.mjs`
- `docs/superpowers/specs/2026-08-24-ubuntu-linux-desktop-design.md` (this file)

Modify:

- `package.json` scripts: `linux:bootstrap`, `linux:build`, `linux:start`
- `source/shared` / settings store default provider on Linux
- `source/electron-main/window-chrome.ts` only if frameless Linux chrome is unusable
- `README.md` Linux v1 section (requirements, commands, explicit non-goals)
- `.gitignore` for `.build/linux/` and `.cache/linux/` if not already covered by `.build` / `.cache`

Do not modify:

- `scripts/package-macos.mjs` Darwin guard
- `scripts/lib/system-tools.mjs` macOS tool paths (Linux scripts must not import them as required binaries)
- Official renderer bytes except the existing hash-recorded Router settings transform in `scripts/lib/router-renderer-patch.mjs`. Linux staging must apply that same patch so Settings → Router exists.

## Tooling on the target machine

Known at spec time:

- Ubuntu 22.04.5 LTS x86_64
- Node v22.23.1; nvm has 16/18/20/22, not 26. Repo `engines` is `>=26.5.0 <27`. Install Node 26.5.x via nvm for build scripts if `npm ci` / typecheck refuse 22. Runtime of the app is Electron 42's bundled Node, not the host Node.
- `7z` available
- Docker Engine 28.x available (stretch sandbox only)
- Claude Code 2.1.241 at `~/.local/bin/claude`, signed in
- Git LFS pointers for the DMG/EXE are not materialized (134-byte pointer files). Bootstrap must download or `git lfs pull`.

## Risks

1. **7z cannot extract the UDZO DMG.** Mitigation: fail clearly; then try `dmg2img`/`7z` combo or the Windows NSIS asar-only fallback with hash check.
2. **`better-sqlite3` rebuild against Electron 42 headers fails on Ubuntu 22.04.** Mitigation: use `@electron/rebuild` or `node-gyp` with `npm_config_runtime=electron` and the headers Electron already downloads. If recovered host can run on `node:sqlite` alone, prove it with a loader test before dropping `better-sqlite3`; do not drop it on speculation.
3. **Frameless window has no drag handle on Linux.** Mitigation: `frame: true` on Linux only.
4. **Electron cannot see Claude Code because `PATH` is minimal.** Mitigation: launch wrapper prepends `~/.local/bin`.
5. **Official renderer assumes Mac-only UI chrome or fonts.** Mitigation: accept visual differences; v1 gate is "official renderer loaded", not pixel match.
6. **Claude Agent SDK / Claude Code 2.1.x protocol drift vs reconstructed 0.18 wiring.** Mitigation: one real chat turn is the gate; if the SDK call fails, fix the Linux launch env or the existing `queryClaude` options, do not rewrite the router.

## Implementation order

1. Tests for Linux default provider and "no Darwin tools / no Mach-O natives" invariants.
2. Linux bootstrap (download, checksum, extract, hydrate).
3. Linux native rebuild + stage.
4. Linux start wrapper + README.
5. Manual chat-turn acceptance on this machine.
6. Stop. AppImage and extra providers are later specs.
