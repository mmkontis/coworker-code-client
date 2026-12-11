// The only bridge between the page and the main process: a few named calls, no Node in the page.
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("coworker", {
  info: () => ipcRenderer.invoke("app:info"),
  start: () => ipcRenderer.invoke("session:start"),
  send: (text: string) => ipcRenderer.invoke("session:send", text),
  interrupt: () => ipcRenderer.invoke("session:interrupt"),
  onItem: (fn: (item: unknown) => void) => ipcRenderer.on("item", (_e, item) => fn(item)),
  onMeta: (fn: (meta: unknown) => void) => ipcRenderer.on("meta", (_e, meta) => fn(meta)),
});
