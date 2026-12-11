// The Claude Code stream-json protocol, with no Electron or Node process code in it, so the same file runs in the
// main process, in tests and (later) in a headless server. It mirrors what ClaudeEngine.swift does in the Mac app:
// `system/init` gives the session id, `stream_event` deltas grow live text, `assistant` replaces the live text with
// the final blocks, `result` ends the turn.

export type ItemKind = "user" | "assistant" | "thinking" | "tool" | "note" | "error";

export interface Item {
  id: string;
  kind: ItemKind;
  text: string;
  live?: boolean;
  toolName?: string;
  toolInput?: string;
  parent?: string | null;
}

export interface SessionInfo {
  sessionId?: string;
  model?: string;
  cwd?: string;
  version?: string;
  tools?: string[];
  permissionMode?: string;
}

export interface TurnResult {
  isError: boolean;
  text: string;
  durationMs?: number;
  costUsd?: number;
}

/** Splits a byte stream into lines. The CLI prints one JSON object per line; a chunk can end mid-line. */
export class LineSplitter {
  private buf = "";
  push(chunk: string): string[] {
    this.buf += chunk;
    const parts = this.buf.split("\n");
    this.buf = parts.pop() ?? "";
    return parts.map((l) => l.replace(/\r$/, "")).filter((l) => l.trim().length > 0);
  }
  flush(): string[] {
    const rest = this.buf.trim();
    this.buf = "";
    return rest ? [rest] : [];
  }
}

type Json = Record<string, any>;

/** Builds the transcript from stream-json lines. Pure: feed it lines, read `items`, `info` and `lastResult`. */
export class Transcript {
  items: Item[] = [];
  info: SessionInfo = {};
  lastResult?: TurnResult;
  rateLimit?: Json;
  /** Called after every change, with the item that changed (undefined for info and result changes). */
  onChange?: (item?: Item) => void;

  private streamMsg = new Map<string, string>(); // parent key -> message id being streamed
  private liveItems = new Map<string, string>(); // "msgId:index" -> item id
  private seq = 0;

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}-${this.seq}`;
  }

  private find(id: string): Item | undefined {
    return this.items.find((i) => i.id === id);
  }

  addUser(text: string): Item {
    const item: Item = { id: this.nextId("u"), kind: "user", text };
    this.items.push(item);
    this.onChange?.(item);
    return item;
  }

  addNote(text: string, kind: "note" | "error" = "note"): Item {
    const item: Item = { id: this.nextId("n"), kind, text };
    this.items.push(item);
    this.onChange?.(item);
    return item;
  }

  /** Feeds one line. Returns the parsed message, or undefined when the line is not JSON. */
  feed(line: string): Json | undefined {
    let m: Json;
    try {
      m = JSON.parse(line);
    } catch {
      return undefined;
    }
    switch (m.type) {
      case "system":
        this.system(m);
        break;
      case "stream_event":
        this.stream(m);
        break;
      case "assistant":
        this.assistant(m);
        break;
      case "result":
        this.result(m);
        break;
      case "rate_limit_event":
        this.rateLimit = m.rate_limit_info;
        break;
      default:
        break;
    }
    return m;
  }

  private system(m: Json) {
    if (m.subtype !== "init") return;
    this.info = {
      sessionId: m.session_id,
      model: m.model,
      cwd: m.cwd,
      version: m.claude_code_version,
      tools: Array.isArray(m.tools) ? m.tools : undefined,
      permissionMode: m.permissionMode,
    };
    this.onChange?.();
  }

  private stream(m: Json) {
    const e = m.event;
    if (!e || typeof e.type !== "string") return;
    const pk = m.parent_tool_use_id ?? "root";
    switch (e.type) {
      case "message_start":
        if (e.message?.id) this.streamMsg.set(pk, e.message.id);
        break;
      case "content_block_start": {
        const msgId = this.streamMsg.get(pk);
        const bt = e.content_block?.type;
        if (!msgId || typeof e.index !== "number" || (bt !== "text" && bt !== "thinking")) return;
        const item: Item = {
          id: this.nextId("a"),
          kind: bt === "text" ? "assistant" : "thinking",
          text: "",
          live: true,
          parent: m.parent_tool_use_id ?? null,
        };
        this.liveItems.set(`${msgId}:${e.index}`, item.id);
        this.items.push(item);
        this.onChange?.(item);
        break;
      }
      case "content_block_delta": {
        const msgId = this.streamMsg.get(pk);
        if (!msgId || typeof e.index !== "number") return;
        const id = this.liveItems.get(`${msgId}:${e.index}`);
        const item = id ? this.find(id) : undefined;
        const piece: string = e.delta?.text ?? e.delta?.thinking ?? "";
        if (!item || !piece) return;
        item.text += piece;
        this.onChange?.(item);
        break;
      }
      default:
        break;
    }
  }

  private assistant(m: Json) {
    const msg = m.message;
    if (!msg) return;
    const blocks: Json[] = Array.isArray(msg.content) ? msg.content : [];
    blocks.forEach((b, index) => {
      if (b.type === "text" || b.type === "thinking") {
        const text: string = b.type === "text" ? b.text ?? "" : b.thinking ?? "";
        const kind: ItemKind = b.type === "text" ? "assistant" : "thinking";
        // The live item for this block, when the deltas made one: the final text replaces what streamed.
        const liveId = msg.id ? this.liveItems.get(`${msg.id}:${index}`) : undefined;
        const live = liveId ? this.find(liveId) : undefined;
        if (live) {
          live.text = text;
          live.live = false;
          this.onChange?.(live);
        } else {
          // No deltas (older CLIs, or the CLI's own synthetic messages such as "Not logged in").
          const item: Item = { id: this.nextId("a"), kind, text, parent: m.parent_tool_use_id ?? null };
          if (msg.model === "<synthetic>") item.kind = "error";
          this.items.push(item);
          this.onChange?.(item);
        }
      } else if (b.type === "tool_use") {
        const item: Item = {
          id: b.id ?? this.nextId("t"),
          kind: "tool",
          text: "",
          toolName: b.name,
          toolInput: JSON.stringify(b.input ?? {}, null, 2),
          parent: m.parent_tool_use_id ?? null,
        };
        if (!this.find(item.id)) {
          this.items.push(item);
          this.onChange?.(item);
        }
      }
    });
  }

  private result(m: Json) {
    for (const item of this.items) item.live = false;
    this.lastResult = {
      isError: Boolean(m.is_error) || (typeof m.subtype === "string" && m.subtype.startsWith("error")),
      text: typeof m.result === "string" ? m.result : "",
      durationMs: m.duration_ms,
      costUsd: m.total_cost_usd,
    };
    this.onChange?.();
  }
}

/** The line to write to the CLI's stdin for one user message. */
export function userMessage(text: string, sessionId?: string): string {
  return JSON.stringify({
    type: "user",
    message: { role: "user", content: [{ type: "text", text }] },
    parent_tool_use_id: null,
    session_id: sessionId ?? "",
  });
}
