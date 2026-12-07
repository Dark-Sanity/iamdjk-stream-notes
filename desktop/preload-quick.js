"use strict";
/* Bridge for the quick-note window: save a note, close, and hear when it is shown. */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("djkQuickHost", {
  save: (text, urgent) => ipcRenderer.send("djk:quick-save", { text: String(text), urgent: !!urgent }),
  close: () => ipcRenderer.send("djk:quick-close"),
  onShow: (callback) => { ipcRenderer.on("djk:quick-show", () => callback()); }
});
