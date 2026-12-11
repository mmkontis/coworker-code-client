#!/usr/bin/env node
// A stand-in for `claude -p --input-format stream-json --output-format stream-json`: for each user message on stdin
// it replays a stream recorded from the real CLI (test/fixtures/hello.jsonl), with a small delay between lines so
// the chat view really streams. Used where no signed-in CLI exists (Docker, CI). FAKE_CLAUDE_FIXTURE picks another file.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = process.env.FAKE_CLAUDE_FIXTURE ?? join(here, "fixtures", "hello.jsonl");
const lines = readFileSync(fixture, "utf8").split("\n").filter((l) => l.trim());
const delay = Number(process.env.FAKE_CLAUDE_DELAY_MS ?? 60);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cwd = process.cwd().replace(/\\/g, "\\\\");

if (!process.argv.includes("--input-format") || !process.argv.includes("stream-json")) {
  console.error("fake-claude: expected --input-format stream-json");
  process.exit(2);
}

const rl = createInterface({ input: process.stdin });
let busy = Promise.resolve();
rl.on("line", (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.type === "control_request") {
    process.stdout.write(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: m.request_id } }) + "\n");
    return;
  }
  if (m.type !== "user") return;
  busy = busy.then(async () => {
    for (const l of lines) {
      process.stdout.write(l.replace("$CWD", cwd) + "\n");
      await sleep(delay);
    }
  });
});
rl.on("close", () => busy.then(() => process.exit(0)));
