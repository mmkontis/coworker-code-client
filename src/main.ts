// Electron main process: one window, one Claude Code session per chat, transcript changes sent to the renderer.
// `--selftest=<dir>` runs one throwaway turn in a scratch folder, saves a screenshot and the stream, and exits:
// that is how CI and Docker prove it runs on Linux and Windows.

import { app, BrowserWindow, ipcMain } from "electron";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ClaudeSession } from "./core/claude-session";

const selftestArg = process.argv.find((a) => a.startsWith("--selftest"));
const selftestDir = selftestArg ? resolve(selftestArg.split("=")[1] || "out/selftest") : undefined;
const THROWAWAY_PROMPT = process.env.COWORKER_SELFTEST_PROMPT ??
  "This is a throwaway test of a chat app prototype. Reply with two short sentences saying hello from the cross-platform prototype, no tools.";

// Containers and CI runners have no GPU and often no user namespaces.
if (selftestDir || process.env.COWORKER_NO_GPU) {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch("disable-gpu");
}

let win: BrowserWindow | undefined;
let session: ClaudeSession | undefined;

function scratchFolder(): string {
  return mkdtempSync(join(tmpdir(), "coworker-cross-scratch-"));
}

function push(channel: string, payload: unknown) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function startSession(cwd: string, extraArgs: string[] = []): ClaudeSession {
  session?.stop();
  const s = new ClaudeSession({
    cwd,
    model: process.env.COWORKER_MODEL || "haiku",
    configDir: process.env.COWORKER_CLAUDE_CONFIG_DIR || undefined,
    extraArgs,
  });
  s.transcript.onChange = (item) => {
    if (item) push("item", item);
    else push("meta", { info: s.transcript.info, result: s.transcript.lastResult, running: s.running });
  };
  s.onExit = (code) => push("meta", { info: s.transcript.info, result: s.transcript.lastResult, running: false, exitCode: code });
  s.start();
  push("meta", { info: s.transcript.info, running: true, cwd });
  session = s;
  return s;
}

ipcMain.handle("session:start", () => {
  const cwd = scratchFolder();
  startSession(cwd, ["--no-session-persistence"]);
  return { cwd };
});
ipcMain.handle("session:send", (_e, text: string) => session?.send(text));
ipcMain.handle("session:interrupt", () => session?.interrupt());
ipcMain.handle("app:info", () => ({ platform: process.platform, arch: process.arch, electron: process.versions.electron, selftest: !!selftestDir }));

async function createWindow() {
  win = new BrowserWindow({
    width: 980,
    height: 720,
    title: "Coworker Code",
    backgroundColor: "#ffffff",
    // A self-test shows its window except on a Mac (where it would pop up on the desk): a hidden window may not paint.
    show: !selftestDir || process.platform !== "darwin" || !!process.env.COWORKER_SELFTEST_SHOW,
    webPreferences: { preload: join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  await win.loadFile(join(__dirname, "renderer", "index.html"));
}

async function runSelftest(dir: string) {
  mkdirSync(dir, { recursive: true });
  const cwd = scratchFolder();
  const s = startSession(cwd, ["--no-session-persistence"]);
  const timeoutMs = Number(process.env.COWORKER_SELFTEST_TIMEOUT_MS ?? 120000);
  const sawResult = await new Promise<boolean>((done) => {
    const timer = setTimeout(() => done(false), timeoutMs);
    const prev = s.transcript.onChange;
    s.transcript.onChange = (item) => {
      prev?.(item);
      if (!item && s.transcript.lastResult) {
        clearTimeout(timer);
        done(true);
      }
    };
    s.onExit = (code) => {
      push("meta", { info: s.transcript.info, result: s.transcript.lastResult, running: false, exitCode: code });
      setTimeout(() => { clearTimeout(timer); done(!!s.transcript.lastResult); }, 300);
    };
    s.send(THROWAWAY_PROMPT);
  });
  await new Promise((r) => setTimeout(r, 800)); // let the last paint land
  const image = await win!.webContents.capturePage();
  writeFileSync(join(dir, `screenshot-${process.platform}-${process.arch}.png`), image.toPNG());
  writeFileSync(join(dir, "stream.jsonl"), s.raw.join("\n") + "\n");
  const summary = {
    platform: process.platform,
    arch: process.arch,
    electron: process.versions.electron,
    node: process.versions.node,
    cwd,
    sawInit: !!s.transcript.info.sessionId,
    sawResult,
    result: s.transcript.lastResult,
    cli: s.transcript.info,
    deltas: s.raw.filter((l) => l.includes('"content_block_delta"')).length,
    items: s.transcript.items,
    stderrTail: s.stderrTail.slice(-1500),
  };
  writeFileSync(join(dir, "summary.json"), JSON.stringify(summary, null, 2));
  console.log(`selftest: init=${summary.sawInit} result=${sawResult} error=${summary.result?.isError ?? "-"} deltas=${summary.deltas} -> ${dir}`);
  s.stop();
  // Passing means the stream-json round trip worked: the CLI started, took our message and ended the turn.
  app.exit(summary.sawInit && sawResult ? 0 : 1);
}

app.whenReady().then(async () => {
  await createWindow();
  if (selftestDir) await runSelftest(selftestDir);
});

app.on("window-all-closed", () => {
  session?.stop();
  app.quit();
});
