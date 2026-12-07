"use strict";
/* The door Firebot knocks on. A tiny web server that only this PC can reach
   (127.0.0.1), and that only acts on requests carrying the app's key.

   Firebot's HTTP Request effect calls:
     http://127.0.0.1:<port>/reminder?key=<key>&from=$user&text=$encodeForUrl[$arg[all]]
   POST works too, with the text in the body (JSON, form or plain text). */
const http = require("http");
const crypto = require("crypto");

const MAX_BODY = 4096;

function sameKey(given, expected) {
  if (typeof given !== "string" || !expected) return false;
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("too long"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function fromBody(body, contentType) {
  const type = String(contentType || "").toLowerCase();
  if (!body) return {};
  if (type.includes("json")) {
    try {
      const data = JSON.parse(body);
      if (data && typeof data === "object") return { text: data.text, from: data.from || data.user || data.username };
      return { text: String(data) };
    } catch (_) {
      return { text: body };
    }
  }
  if (type.includes("x-www-form-urlencoded")) {
    const form = new URLSearchParams(body);
    return { text: form.get("text") || "", from: form.get("from") || "" };
  }
  return { text: body };
}

/* "$arg[all]" arriving as-is means Firebot did not recognise the variable. */
function looksUnfilled(text) {
  return /^\$[a-zA-Z]+(\[.*\])?$/.test(String(text).trim());
}

function createFirebotListener({ getKey, onReminder, log = () => {}, maxPerMinute = 20 }) {
  let server = null;
  let status = { state: "starting", port: null, error: null };
  let recent = [];

  function reply(res, code, body) {
    res.writeHead(code, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    });
    res.end(JSON.stringify(body));
  }

  async function handle(req, res) {
    let url;
    try {
      url = new URL(req.url, "http://127.0.0.1");
    } catch (_) {
      return reply(res, 400, { ok: false, error: "Bad address" });
    }
    const route = url.pathname.replace(/\/+$/, "") || "/";
    if (route !== "/reminder" && route !== "/ping") return reply(res, 404, { ok: false, error: "Not found" });
    if (req.method !== "GET" && req.method !== "POST") return reply(res, 405, { ok: false, error: "Use GET or POST" });

    const key = url.searchParams.get("key") || req.headers["x-djk-key"];
    if (!sameKey(Array.isArray(key) ? key[0] : key, getKey())) {
      return reply(res, 401, { ok: false, error: "Wrong or missing key. Copy the address again from the app's Settings." });
    }
    if (route === "/ping") return reply(res, 200, { ok: true, app: "IamDJK Stream Notes" });

    let text = url.searchParams.get("text") || "";
    let from = url.searchParams.get("from") || "";
    if (req.method === "POST") {
      let body;
      try {
        body = await readBody(req);
      } catch (error) {
        return reply(res, error.status || 400, { ok: false, error: "The message is too long" });
      }
      const parsed = fromBody(body, req.headers["content-type"]);
      if (!text && parsed.text != null) text = String(parsed.text);
      if (!from && parsed.from != null) from = String(parsed.from);
    }

    if (!text.trim()) return reply(res, 400, { ok: false, error: "No reminder text. Type something after !reminder." });
    if (looksUnfilled(text)) {
      return reply(res, 400, { ok: false, error: "Firebot sent the variable name instead of the message. Pick the variable again from Firebot's $vars button." });
    }
    if (looksUnfilled(from)) from = "";

    const now = Date.now();
    recent = recent.filter((at) => now - at < 60000);
    if (recent.length >= maxPerMinute) return reply(res, 429, { ok: false, error: "Too many reminders in a minute. Try again shortly." });
    recent.push(now);

    try {
      const result = onReminder({ text, from });
      reply(res, 200, { ok: true, saved: !!(result && result.saved) });
    } catch (error) {
      log("Saving a chat reminder failed: " + error.message);
      reply(res, 500, { ok: false, error: "The app could not save the reminder" });
    }
  }

  function stop() {
    return new Promise((resolve) => {
      if (!server) return resolve();
      const closing = server;
      server = null;
      closing.close(() => resolve());
      if (closing.closeAllConnections) closing.closeAllConnections();
    });
  }

  /* Resolves with the status either way; a busy port is reported, not thrown. */
  async function start(port) {
    await stop();
    status = { state: "starting", port, error: null };
    return new Promise((resolve) => {
      const next = http.createServer((req, res) => {
        handle(req, res).catch((error) => {
          log("Firebot listener error: " + error.message);
          if (!res.headersSent) reply(res, 500, { ok: false, error: "Something went wrong" });
        });
      });
      next.requestTimeout = 5000;
      next.headersTimeout = 5000;
      next.once("error", (error) => {
        status = {
          state: "error",
          port,
          error: error.code === "EADDRINUSE" ? "port " + port + " is already used by another program" : error.message
        };
        log("Firebot listener could not start: " + status.error);
        resolve(status);
      });
      // 127.0.0.1 only: nothing else on the network can reach it.
      next.listen(port, "127.0.0.1", () => {
        server = next;
        next.on("error", (error) => log("Firebot listener error: " + error.message));
        status = { state: "listening", port: next.address().port, error: null };
        resolve(status);
      });
    });
  }

  return { start, stop, status: () => status };
}

module.exports = { createFirebotListener, looksUnfilled };
