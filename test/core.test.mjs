// Unit tests for the protocol core, in plain Node (no Electron): node --test test/
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const { LineSplitter, Transcript, userMessage } = require("../dist/core/streamjson.js");
const { launchFor, cliEnv, ClaudeSession } = require("../dist/core/claude-session.js");

const fixture = readFileSync(join(here, "fixtures", "hello.jsonl"), "utf8");

test("splits lines across chunk boundaries and CRLF", () => {
  const s = new LineSplitter();
  assert.deepEqual(s.push('{"a":1}\r\n{"b"'), ['{"a":1}']);
  assert.deepEqual(s.push(':2}\n'), ['{"b":2}']);
  assert.deepEqual(s.flush(), []);
});

test("a recorded real turn streams into one assistant item and ends", () => {
  const t = new Transcript();
  const seen = [];
  t.onChange = (item) => item?.kind === "assistant" && seen.push(item.text);
  for (const line of fixture.split("\n").filter(Boolean)) t.feed(line);
  assert.equal(t.info.sessionId, "00000000-0000-4000-8000-000000000001");
  const replies = t.items.filter((i) => i.kind === "assistant");
  assert.equal(replies.length, 1);
  assert.match(replies[0].text, /^Hello from the cross-platform prototype!/);
  assert.equal(replies[0].live, false);
  assert.ok(seen.length >= 10, "text grew delta by delta");
  assert.ok(seen[0].length < seen[seen.length - 1].length);
  assert.equal(t.lastResult.isError, false);
});

test("the CLI's own synthetic message (not logged in) shows as an error", () => {
  const t = new Transcript();
  t.feed(JSON.stringify({ type: "assistant", message: { id: "m1", model: "<synthetic>", content: [{ type: "text", text: "Not logged in · Please run /login" }] } }));
  t.feed(JSON.stringify({ type: "result", subtype: "success", is_error: true, result: "Not logged in · Please run /login" }));
  assert.equal(t.items[0].kind, "error");
  assert.equal(t.lastResult.isError, true);
});

test("user message line matches what the Mac app sends", () => {
  assert.deepEqual(JSON.parse(userMessage("hi", "s1")), {
    type: "user", message: { role: "user", content: [{ type: "text", text: "hi" }] }, parent_tool_use_id: null, session_id: "s1",
  });
});

test("Windows: npm's claude.cmd goes through cmd.exe, claude.exe runs directly, JS runs with Electron as Node", () => {
  const cmd = launchFor("C:\\Users\\A B\\AppData\\Roaming\\npm\\claude.cmd", ["-p", "--verbose"], "win32", "electron.exe");
  assert.equal(cmd.command, "cmd.exe");
  assert.equal(cmd.verbatim, true);
  assert.equal(cmd.args[3], '""C:\\Users\\A B\\AppData\\Roaming\\npm\\claude.cmd" -p --verbose"');
  assert.deepEqual(launchFor("C:\\x\\claude.exe", ["-p"], "win32"), { command: "C:\\x\\claude.exe", args: ["-p"], verbatim: false });
  assert.equal(launchFor("/t/fake-claude.mjs", ["-p"], "linux", "/e/electron").command, "/e/electron");
});

test("the CLI environment drops a parent Claude Code session's variables and sets the profile", () => {
  const env = cliEnv({ PATH: "/bin", CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "x", CLAUDE_CODE_ENTRYPOINT: "sdk-cli", HOME: "/h" }, "/p");
  assert.deepEqual(env, { PATH: "/bin", HOME: "/h", CLAUDE_CONFIG_DIR: "/p" });
});

test("a full session against the fake CLI: spawn, send, stream, result", async () => {
  const s = new ClaudeSession({ cwd: here, claudePath: join(here, "fake-claude.mjs") });
  process.env.FAKE_CLAUDE_DELAY_MS = "1";
  const done = new Promise((r) => { s.transcript.onChange = (item) => { if (!item && s.transcript.lastResult) r(); }; });
  s.start();
  s.send("hello");
  await done;
  s.stop();
  assert.equal(s.transcript.items.filter((i) => i.kind === "assistant").length, 1);
  assert.equal(s.transcript.lastResult.isError, false);
});
