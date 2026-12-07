"use strict";
/* Check for updates. Asks GitHub for the newest published release of this
   app and, when one is newer than the copy that is running, downloads its
   installer and hands over to it. Nothing here runs unless he asks for it. */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const REPO = "Dark-Sanity/iamdjk-stream-notes";
const API_URL = "https://api.github.com/repos/" + REPO + "/releases/latest";
const PAGE_URL = "https://github.com/" + REPO + "/releases/latest";
const DOWNLOAD_PREFIX = "https://github.com/" + REPO + "/releases/download/";
const INSTALLER_NAME = /^IamDJK-Stream-Notes-Setup-\d+\.\d+\.\d+\.exe$/;
const MAX_INSTALLER_BYTES = 600 * 1024 * 1024;
const CHECK_TIMEOUT_MS = 15000;
const STALL_TIMEOUT_MS = 30000;

/* "v1.4.0" or "1.4.0" gives [1, 4, 0]. Anything else is not a version we ship. */
function parseVersion(text) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(text == null ? "" : text).trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function isNewer(candidate, current) {
  const a = parseVersion(candidate);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

function fail(message) {
  const error = new Error(message);
  error.plain = true; // already worded for the settings page
  return error;
}

/* Turns GitHub's answer into the few facts we need, or says what is wrong with it. */
function readRelease(json, downloadPrefix) {
  const numbers = json && typeof json === "object" ? parseVersion(json.tag_name) : null;
  if (!numbers) throw fail("GitHub's answer could not be read");
  const version = numbers.join(".");
  const assets = Array.isArray(json.assets) ? json.assets : [];
  const asset = assets.find((entry) =>
    entry && entry.name === "IamDJK-Stream-Notes-Setup-" + version + ".exe" && INSTALLER_NAME.test(entry.name) &&
    typeof entry.browser_download_url === "string" && entry.browser_download_url.startsWith(downloadPrefix));
  if (!asset) throw fail("version " + version + " is out, but its installer is not there yet");
  const size = Number(asset.size);
  const digest = /^sha256:([0-9a-f]{64})$/i.exec(String(asset.digest || ""));
  return {
    version,
    name: asset.name,
    url: asset.browser_download_url,
    size: Number.isFinite(size) && size > 0 ? size : 0,
    sha256: digest ? digest[1].toLowerCase() : ""
  };
}

/* Windows will not delete or run a file that is still open for writing, so
   "written" is not enough: wait until the file has really been closed. */
function whenClosed(stream) {
  return new Promise((resolve) => {
    if (stream.closed) resolve();
    else stream.once("close", resolve);
  });
}

function explain(error, fallback) {
  if (error && error.plain) return error.message;
  if (error && (error.name === "TimeoutError" || error.name === "AbortError")) return "GitHub took too long to answer";
  return fallback;
}

/* options:
     current        the version that is running, e.g. "0.2.0"
     fetch          fetch(url, init), the app passes Electron's so Windows proxy settings apply
     dir            folder for the downloaded installer
     launch(file)   starts the installer and quits the app; may return a promise
     onChange(view) called with a fresh copy of the status on every change
     canInstall     false when this copy was not put there by the installer
     apiUrl, downloadPrefix   only the tests point these somewhere else */
function createUpdater(options) {
  const fetchFn = options.fetch;
  const log = options.log || (() => {});
  const apiUrl = options.apiUrl || API_URL;
  const downloadPrefix = options.downloadPrefix || DOWNLOAD_PREFIX;
  const stallMs = options.stallMs || STALL_TIMEOUT_MS;
  const view = {
    state: "idle", // idle, checking, current, available, downloading, installing, error
    latest: null,
    progress: 0,
    error: null,
    canInstall: !!options.canInstall,
    updated: !!options.updated
  };
  let release = null;
  let download = null;

  function set(changes) {
    Object.assign(view, changes);
    if (options.onChange) options.onChange(Object.assign({}, view));
  }

  function busy() {
    return view.state === "checking" || view.state === "downloading" || view.state === "installing";
  }

  async function check() {
    if (busy()) return;
    set({ state: "checking", error: null, progress: 0 });
    try {
      let response;
      try {
        response = await fetchFn(apiUrl, {
          headers: { Accept: "application/vnd.github+json" },
          signal: AbortSignal.timeout(CHECK_TIMEOUT_MS)
        });
      } catch (error) {
        throw fail(explain(error, "GitHub could not be reached. Check the internet connection"));
      }
      if (response.status === 404) throw fail("no published version was found");
      if (response.status === 403 || response.status === 429) throw fail("GitHub is busy. Try again in a few minutes");
      if (!response.ok) throw fail("GitHub answered with an error (" + response.status + ")");
      let json;
      try { json = await response.json(); } catch (_) { throw fail("GitHub's answer could not be read"); }
      // The version comes first: when nothing newer is out, the installer is of no interest.
      const numbers = json && typeof json === "object" ? parseVersion(json.tag_name) : null;
      if (!numbers) throw fail("GitHub's answer could not be read");
      const latest = numbers.join(".");
      if (!isNewer(latest, options.current)) {
        release = null;
        set({ state: "current", latest });
        return;
      }
      release = readRelease(json, downloadPrefix);
      log("Update found: " + release.version);
      set({ state: "available", latest: release.version });
    } catch (error) {
      release = null;
      log("Update check failed: " + error.message);
      set({ state: "error", latest: null, error: "Could not check for updates: " + explain(error, "something went wrong") + "." });
    }
  }

  async function fetchInstaller(target, job) {
    const watch = () => {
      clearTimeout(job.stall);
      job.stall = setTimeout(() => { job.stalled = true; job.abort.abort(); }, stallMs);
    };
    let response;
    try {
      watch();
      response = await fetchFn(target.url, { signal: job.abort.signal });
    } catch (error) {
      clearTimeout(job.stall);
      if (job.cancelled) throw error;
      throw fail(job.stalled ? "GitHub took too long to answer" : "GitHub could not be reached. Check the internet connection");
    }
    if (!response.ok || !response.body) {
      clearTimeout(job.stall);
      throw fail("GitHub answered with an error (" + response.status + ")");
    }

    await fs.promises.rm(options.dir, { recursive: true, force: true });
    await fs.promises.mkdir(options.dir, { recursive: true });
    const file = path.join(options.dir, target.name);
    const out = fs.createWriteStream(file);
    let diskError = null;
    out.on("error", (error) => { diskError = error; });
    const hash = crypto.createHash("sha256");
    const reader = response.body.getReader();
    let bytes = 0;
    let shown = -1;
    try {
      for (;;) {
        watch();
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > MAX_INSTALLER_BYTES || (target.size && bytes > target.size)) throw fail("the download was bigger than it should be");
        hash.update(value);
        if (diskError) throw diskError;
        if (!out.write(value)) await new Promise((resolve) => out.once("drain", resolve));
        const percent = target.size ? Math.floor((bytes / target.size) * 100) : 0;
        if (percent !== shown) {
          shown = percent;
          set({ progress: percent });
        }
      }
      out.end();
      await whenClosed(out);
      if (diskError) throw diskError;
    } catch (error) {
      out.destroy();
      await whenClosed(out);
      await fs.promises.rm(file, { force: true }).catch(() => {});
      if (job.cancelled || error.plain) throw error;
      if (job.stalled) throw fail("the download stopped part-way");
      if (error.code === "ENOSPC") throw fail("the disk is full");
      if (error.code) throw fail("the file could not be saved (" + error.code + ")");
      throw fail("the download was cut off");
    } finally {
      clearTimeout(job.stall);
    }

    const wrongSize = target.size && bytes !== target.size;
    const wrongHash = target.sha256 && hash.digest("hex") !== target.sha256;
    if (wrongSize || wrongHash) {
      await fs.promises.rm(file, { force: true }).catch(() => {});
      throw fail("the download did not arrive in one piece");
    }
    return file;
  }

  async function install() {
    if (view.state !== "available" || !release || !view.canInstall) return;
    const target = release;
    const job = { abort: new AbortController(), cancelled: false, stalled: false, stall: null };
    download = job;
    set({ state: "downloading", progress: 0, error: null });
    let file;
    try {
      file = await fetchInstaller(target, job);
    } catch (error) {
      download = null;
      if (job.cancelled) {
        set({ state: "available", progress: 0 });
        return;
      }
      log("Update download failed: " + error.message);
      set({ state: "error", progress: 0, error: "Could not download the update: " + explain(error, "something went wrong") + "." });
      return;
    }
    download = null;
    set({ state: "installing", progress: 100 });
    try {
      log("Starting the installer for " + target.version);
      await options.launch(file);
    } catch (error) {
      log("The installer did not start: " + error.message);
      set({ state: "error", error: "The installer could not be started. Use the download page instead." });
    }
  }

  function cancel() {
    if (view.state !== "downloading" || !download) return;
    download.cancelled = true;
    download.abort.abort();
  }

  /* Clears out an installer left behind by an earlier update. */
  function tidy() {
    if (busy()) return;
    fs.rm(options.dir, { recursive: true, force: true }, () => {});
  }

  return {
    check,
    install,
    cancel,
    tidy,
    get view() { return Object.assign({}, view); }
  };
}

module.exports = { createUpdater, parseVersion, isNewer, readRelease, API_URL, PAGE_URL, DOWNLOAD_PREFIX };
