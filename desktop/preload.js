"use strict";
/* The bridge between the page and the main process. The page gets exactly
   these functions and nothing else: no file access, no Node. */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("djkHost", {
  kind: "desktop",
  getState: () => ipcRenderer.invoke("djk:getState"),
  getStatus: () => ipcRenderer.invoke("djk:getStatus"),
  dispatch: (action) => ipcRenderer.send("djk:dispatch", action),
  onState: (callback) => { ipcRenderer.on("djk:state", (_event, state) => callback(state)); },
  onStatus: (callback) => { ipcRenderer.on("djk:status", (_event, status) => callback(status)); },
  onEvent: (callback) => { ipcRenderer.on("djk:event", (_event, payload) => callback(payload)); },
  windowAction: (name) => ipcRenderer.send("djk:window", name),
  sendTest: () => ipcRenderer.invoke("djk:sendTest"),
  update: (name) => ipcRenderer.send("djk:update", name),
  copy: (text) => ipcRenderer.invoke("djk:copy", text)
});
