// The chat view. Items arrive from the main process by id; a live assistant item grows with each delta.
const $ = (id) => document.getElementById(id);
const transcript = $("transcript");
const nodes = new Map();
let running = false;

function inline(text) {
  const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return esc.replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
}

function render(item) {
  let el = nodes.get(item.id);
  if (!el) {
    el = document.createElement("div");
    nodes.set(item.id, el);
    transcript.appendChild(el);
  }
  el.className = `msg ${item.kind}${item.live ? " live" : ""}`;
  if (item.kind === "tool") el.textContent = `${item.toolName} ${item.toolInput ?? ""}`;
  else el.innerHTML = inline(item.text);
  transcript.scrollTop = transcript.scrollHeight;
}

function setRunning(on, label) {
  running = on;
  $("status").textContent = label ?? (on ? "Claude is writing" : "");
}

window.coworker.onItem((item) => {
  render(item);
  if (item.kind === "user") setRunning(true);
});

window.coworker.onMeta((meta) => {
  if (meta.cwd) $("where").textContent = `Scratch folder ${meta.cwd}`;
  if (meta.info?.sessionId) {
    $("session-row").textContent = `Session ${meta.info.sessionId.slice(0, 8)}`;
    $("model").textContent = meta.info.model ?? "Claude";
    $("where").textContent = `${meta.info.cwd ?? ""} · Claude Code ${meta.info.version ?? ""}`;
  }
  if (meta.result) {
    const r = meta.result;
    const secs = r.durationMs ? `${(r.durationMs / 1000).toFixed(1)}s` : "";
    const cost = typeof r.costUsd === "number" ? ` · $${r.costUsd.toFixed(4)}` : "";
    setRunning(false, r.isError ? `Turn ended with an error ${secs}` : `Done in ${secs}${cost}`);
  }
  if (meta.running === false && meta.exitCode != null) setRunning(false, `CLI exited (${meta.exitCode})`);
  const ready = meta.running !== false;
  $("input").disabled = !ready;
  $("send").disabled = !ready;
});

async function send() {
  const text = $("input").value.trim();
  if (!text || running) return;
  $("input").value = "";
  await window.coworker.send(text);
}

$("send").addEventListener("click", send);
$("input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
});
$("new").addEventListener("click", async () => {
  transcript.innerHTML = "";
  nodes.clear();
  await window.coworker.start();
});

window.coworker.info().then((i) => {
  $("platform").textContent = `${i.platform} ${i.arch} · Electron ${i.electron}`;
});
