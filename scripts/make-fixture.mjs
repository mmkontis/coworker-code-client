// Turns a recorded stream.jsonl (from a self-test with the real CLI) into a fixture that is safe to commit: only the
// init, stream events, the final assistant message and the result are kept, and anything about the account, the
// machine or the user's skills is dropped, and message and request ids are replaced.
// Usage: node scripts/make-fixture.mjs out/selftest-mac/stream.jsonl test/fixtures/hello.jsonl
import { readFileSync, writeFileSync } from "node:fs";
const [src, dst] = process.argv.slice(2);
const SID = "00000000-0000-4000-8000-000000000001";
const out = [];
for (const line of readFileSync(src, "utf8").split("\n")) {
  if (!line.trim()) continue;
  const m = JSON.parse(line);
  if (m.type === "system" && m.subtype !== "init") continue;
  if (m.type === "rate_limit_event") continue;
  if (m.type === "system") {
    out.push({ type: "system", subtype: "init", cwd: "$CWD", session_id: SID, tools: ["Bash", "Edit", "Read", "Write"],
      mcp_servers: [], model: m.model, permissionMode: m.permissionMode, slash_commands: [], apiKeySource: "none",
      claude_code_version: m.claude_code_version, output_style: "default", agents: [], skills: [], plugins: [], uuid: m.uuid });
    continue;
  }
  m.session_id = SID;
  if (m.type === "result") {
    delete m.permission_denials; delete m.modelUsage; delete m.credential_expires_at;
  }
  out.push(m);
}
// Message and request ids from the recording become numbered placeholders.
const ids = new Map();
const fake = (prefix, real) => {
  if (!ids.has(real)) ids.set(real, `${prefix}_${String(ids.size + 1).padStart(24, "0")}`);
  return ids.get(real);
};
const text = out.map((m) => JSON.stringify(m)).join("\n") + "\n";
writeFileSync(dst, text.replace(/\b(msg|req)_[A-Za-z0-9]{16,}/g, (id, prefix) => fake(prefix, id)));
console.log(`${out.length} lines -> ${dst}`);
