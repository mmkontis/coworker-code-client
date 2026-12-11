// Runs one Claude Code session: a `claude -p` process in stream-json mode that stays alive across turns, the same
// way ClaudeEngine.swift does on the Mac. Node's child_process works the same on Linux, Windows and macOS; the
// differences are where the CLI lives, how a `.cmd` shim is started, and how a process tree is stopped.

import { spawn, spawnSync, ChildProcess } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, extname, join } from "node:path";
import { LineSplitter, Transcript, userMessage } from "./streamjson";

const isWindows = process.platform === "win32";

/** Finds the `claude` executable: COWORKER_CLAUDE_BIN, then PATH, then the native installer's and npm's folders. */
export function locateClaude(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.COWORKER_CLAUDE_BIN) return env.COWORKER_CLAUDE_BIN;
  const names = isWindows ? ["claude.exe", "claude.cmd"] : ["claude"];
  const dirs = (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean);
  const home = homedir();
  dirs.push(join(home, ".local", "bin"), join(home, ".claude", "local"));
  if (isWindows && env.APPDATA) dirs.push(join(env.APPDATA, "npm"));
  if (!isWindows) dirs.push("/usr/local/bin", "/opt/homebrew/bin");
  for (const dir of dirs) {
    for (const name of names) {
      const p = join(dir, name);
      try {
        if (existsSync(p) && statSync(p).isFile()) return p;
      } catch {
        /* unreadable folder on PATH */
      }
    }
  }
  return undefined;
}

/** The environment for the CLI: ours, minus the variables a parent Claude Code session sets for its own children. */
export function cliEnv(base: NodeJS.ProcessEnv, configDir?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const k of Object.keys(env)) {
    if (k === "CLAUDECODE" || k === "CLAUDE_PID" || k.startsWith("CLAUDE_CODE_SESSION") || k.startsWith("CLAUDE_CODE_MESSAGING") ||
        k === "CLAUDE_CODE_ENTRYPOINT" || k === "CLAUDE_CODE_EXECPATH" || k === "CLAUDE_CODE_CHILD_SESSION") {
      delete env[k];
    }
  }
  if (configDir) env.CLAUDE_CONFIG_DIR = configDir; // the account: one profile folder per account, as on the Mac
  return env;
}

export interface SessionOptions {
  cwd: string;
  model?: string;
  configDir?: string;
  permissionMode?: string;
  /** Extra CLI arguments (the prototype's self-test adds --no-session-persistence). */
  extraArgs?: string[];
  claudePath?: string;
}

export interface Launch {
  command: string;
  args: string[];
  verbatim: boolean;
}

/** How to start a given executable on this OS. Pure, so tests can check the Windows rules on any OS. */
export function launchFor(exe: string, args: string[], platform = process.platform, nodeLike = process.execPath): Launch {
  const ext = extname(exe).toLowerCase();
  // A JavaScript CLI (the test double, or an npm install's cli.js): run it with Electron acting as Node, so the
  // user needs no Node install.
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") return { command: nodeLike, args: [exe, ...args], verbatim: false };
  // Windows: npm's `claude.cmd` shim cannot be spawned directly since Node 18.20.2/20.12.2 (CVE-2024-27980), it has
  // to go through cmd.exe. Our arguments are fixed flags (the message goes over stdin), so quoting stays simple.
  if (platform === "win32" && (ext === ".cmd" || ext === ".bat")) {
    const q = (s: string) => (/[\s"&|<>^]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    return { command: "cmd.exe", args: ["/d", "/s", "/c", `"${[q(exe), ...args.map(q)].join(" ")}"`], verbatim: true };
  }
  return { command: exe, args, verbatim: false };
}

export class ClaudeSession {
  readonly transcript = new Transcript();
  /** Every line the CLI printed, for debugging and for recording fixtures. */
  readonly raw: string[] = [];
  stderrTail = "";
  onExit?: (code: number | null) => void;
  onLine?: (line: string) => void;

  private proc?: ChildProcess;
  private splitter = new LineSplitter();
  private readonly opts: SessionOptions;

  constructor(opts: SessionOptions) {
    this.opts = opts;
  }

  get running(): boolean {
    return !!this.proc && this.proc.exitCode === null && !this.proc.killed;
  }

  args(): string[] {
    const a = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
      "--include-partial-messages", "--permission-prompt-tool", "stdio"];
    if (this.opts.model) a.push("--model", this.opts.model);
    if (this.opts.permissionMode && this.opts.permissionMode !== "default") a.push("--permission-mode", this.opts.permissionMode);
    if (this.opts.extraArgs) a.push(...this.opts.extraArgs);
    return a;
  }

  start(): void {
    const exe = this.opts.claudePath ?? locateClaude();
    if (!exe) throw new Error("Claude Code is not installed. Install it from https://claude.com/claude-code and try again.");
    const env = cliEnv(process.env, this.opts.configDir);
    const l = launchFor(exe, this.args());
    if (l.command === process.execPath && process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
    this.transcript.addNote(`Started ${exe} in ${this.opts.cwd}`);
    const p = spawn(l.command, l.args, {
      cwd: this.opts.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true, // no console window flashing up behind a GUI app
      windowsVerbatimArguments: l.verbatim,
    });
    this.proc = p;
    p.stdout!.setEncoding("utf8");
    p.stderr!.setEncoding("utf8");
    p.stdout!.on("data", (chunk: string) => this.consume(this.splitter.push(chunk)));
    p.stderr!.on("data", (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-4000);
    });
    p.on("error", (err) => this.transcript.addNote(`Could not start Claude Code: ${err.message}`, "error"));
    p.on("close", (code) => {
      this.consume(this.splitter.flush());
      if (code && code !== 0 && !this.transcript.lastResult) {
        this.transcript.addNote(`Claude Code exited with code ${code}. ${this.stderrTail.trim().split("\n").slice(-3).join(" ")}`, "error");
      }
      this.onExit?.(code);
    });
  }

  private consume(lines: string[]) {
    for (const line of lines) {
      this.raw.push(line);
      this.onLine?.(line);
      const m = this.transcript.feed(line);
      if (m?.type === "control_request") this.controlRequest(m);
    }
  }

  /** Tool permission prompts. The prototype has no approval UI yet, so it declines every tool, visibly. */
  private controlRequest(m: Record<string, any>) {
    const id = m.request_id;
    const r = m.request ?? {};
    let response: Record<string, any>;
    if (r.subtype === "can_use_tool") {
      this.transcript.addNote(`Declined ${r.tool_name ?? "a tool"}: the prototype has no approvals yet.`);
      response = { subtype: "success", request_id: id, response: { behavior: "deny", message: "The user declined this action in Coworker Code." } };
    } else {
      response = { subtype: "error", request_id: id, error: "Not supported by Coworker Code" };
    }
    this.proc?.stdin?.write(JSON.stringify({ type: "control_response", response }) + "\n");
  }

  send(text: string): void {
    if (!this.proc?.stdin?.writable) throw new Error("The session is not running.");
    this.transcript.addUser(text);
    this.proc.stdin.write(userMessage(text, this.transcript.info.sessionId) + "\n");
  }

  /** Stops the current turn, like Esc in the CLI (stdio control protocol). */
  interrupt(): void {
    this.proc?.stdin?.write(JSON.stringify({ type: "control_request", request_id: `int-${Date.now()}`, request: { subtype: "interrupt" } }) + "\n");
  }

  /** Ends the process and its children. On Windows a cmd.exe shim would leave the CLI running, so kill the tree. */
  stop(): void {
    const p = this.proc;
    if (!p || p.exitCode !== null) return;
    p.stdin?.end();
    if (isWindows && p.pid) spawnSync("taskkill", ["/pid", String(p.pid), "/T", "/F"], { windowsHide: true });
    else p.kill("SIGTERM");
  }
}
