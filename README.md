# Coworker Code for Windows and Linux

Coworker Code is a desktop app for working with Claude Code. This repository is its Windows and Linux client: an
Electron app with a small TypeScript core that drives the Claude Code CLI over stream-json, the same way the Mac app
does.

It is early. One window: New session starts Claude Code in a fresh folder, and the reply streams in as it is written.
Tool permission requests are declined for now (there is no approval screen yet).

## Download

The installers are on the [Releases](https://github.com/mmkontis/coworker-code-client/releases) page.

- **Windows:** `Coworker-Code-<version>-win-x64.exe` (installer) or `.msi`. They are not code-signed yet, so SmartScreen
  may warn: choose More info, then Run anyway.
- **Linux:** `.AppImage` (any distribution: make it executable and run it), `.deb` (Debian, Ubuntu) or `.rpm` (Fedora,
  openSUSE).

Coworker Code needs the Claude Code CLI, installed and signed in: `npm install -g @anthropic-ai/claude-code`, then
`claude` once to sign in.

## Build

```sh
npm install
npm start                  # the app
npm test                   # unit tests (plain Node, no Electron)
npm run selftest           # one throwaway turn: screenshot, stream and summary in out/selftest
npm run dist:linux         # AppImage and .deb (on Linux)
npm run dist:win           # NSIS installer (on Windows)
scripts/linux-docker.sh    # Linux in Docker: tests, AppImage and .deb, self-tests, results in out/linux
```

Every push is built and tested on GitHub's Windows and Linux runners (`.github/workflows/build.yml`): unit tests, two
self-tests per system, the packages, then the installed app once more. A tag `v*` publishes the installers as a
release.

| Path | What |
|---|---|
| `src/core/streamjson.ts` | The protocol, no Node or Electron: line splitter, transcript reducer, user message format. |
| `src/core/claude-session.ts` | Finds the CLI on each system, starts it (Windows `.cmd` shims through `cmd.exe`), cleans the environment, answers control requests, stops the process tree. |
| `src/main.ts` | Electron main process, IPC, `--selftest=<dir>`. |
| `src/preload.ts`, `src/renderer/` | The page and its narrow bridge (context isolation, sandbox, CSP). |
| `test/core.test.mjs` | Unit tests. |
| `test/fake-claude.mjs`, `test/fixtures/hello.jsonl` | A stand-in CLI replaying a recorded stream (account details and ids removed by `scripts/make-fixture.mjs`). |
| `docker/` | The Linux image and the in-container self-test script. |

Self-test environment: `COWORKER_CLAUDE_BIN` (another CLI, e.g. the fake), `COWORKER_CLAUDE_CONFIG_DIR` (the profile
folder, i.e. the account), `COWORKER_MODEL`, `COWORKER_SELFTEST_PROMPT`, `COWORKER_SELFTEST_TIMEOUT_MS`. A self-test
passes when the CLI started (`system/init`) and ended the turn (`result`), whether or not the turn was an error: on the
build machines the CLI is never signed in and answers "Not logged in", which proves the process and protocol path
without an account.
