/**
 * Startup, runtime, and image-generation performance helpers for st-chatu8.
 * Kept dependency-free so both index.js and offline node:test suites can import them directly.
 */

export const CHATU8_ASSET_VERSION = "3.2.4";

/**
 * Fast visibility check for #ch-settings-modal without forcing layout when closed.
 * settings.html initializes `#ch-settings-modal` with inline `style="display: none;"`,
 * `showSettingsPanel()` sets `display: grid`, and `hideSettingsPanel()` sets `display: none`.
 */
export function isChatu8ModalVisible(doc = globalThis.document, win = globalThis.window) {
  const modal = doc?.getElementById?.("ch-settings-modal");
  if (!modal) return false;
  const inlineDisplay = modal.style?.display;
  if (inlineDisplay === "none") return false;
  if (typeof inlineDisplay === "string" && inlineDisplay.length > 0) return true;
  if (typeof win?.getComputedStyle === "function") {
    return win.getComputedStyle(modal).display !== "none";
  }
  return true;
}

/**
 * Checks whether both `#ch-settings-modal` is open and `#st-chatu8-tab-${tabId}` is active.
 */
export function isChatu8TabVisible(tabId, doc = globalThis.document, win = globalThis.window) {
  if (!isChatu8ModalVisible(doc, win)) return false;
  if (!tabId) return true;
  const tab = doc?.getElementById?.(`st-chatu8-tab-${tabId}`);
  if (!tab) return false;
  return Boolean(tab.classList?.contains?.("active"));
}

/**
 * Collects bound setting control elements by O(1) ID lookup instead of building
 * comma-separated selectors that force jQuery/Sizzle into full-document querySelectorAll().
 */
export function collectBoundSettingElements(key, generationTabs, getSuffix, doc = globalThis.document) {
  if (!doc || typeof doc.getElementById !== "function" || !key) return [];
  const matched = [];
  const seen = new Set();
  const baseEl = doc.getElementById(key);
  if (baseEl) {
    seen.add(baseEl);
    matched.push(baseEl);
  }
  if (Array.isArray(generationTabs) && typeof getSuffix === "function") {
    for (let i = 0; i < generationTabs.length; i++) {
      const suffix = getSuffix(generationTabs[i]);
      if (!suffix) continue;
      const el = doc.getElementById(key + suffix);
      if (el && !seen.has(el)) {
        seen.add(el);
        matched.push(el);
      }
    }
  }
  return matched;
}

/**
 * Deduplicates candidate server paths that resolve to the exact same URL
 * (e.g. "/characters/chatu8_config/x.png" and "characters/chatu8_config/x.png" at root "/").
 */
export function dedupeCandidateServerPaths(
  paths,
  baseHref = globalThis.window?.location?.href || "http://127.0.0.1:8000/"
) {
  if (!Array.isArray(paths) || paths.length === 0) return [];
  const uniquePaths = [];
  const seenResolved = new Set();
  for (const rawPath of paths) {
    if (!rawPath || typeof rawPath !== "string") continue;
    let canonical = rawPath;
    try {
      canonical = new URL(rawPath, baseHref).href;
    } catch (_) {
      canonical = rawPath;
    }
    if (!seenResolved.has(canonical)) {
      seenResolved.add(canonical);
      uniquePaths.push(rawPath);
    }
  }
  return uniquePaths;
}

/**
 * Counts non-empty lines without allocating a `split("\n")` array of substrings.
 */
export function countNonEmptyLines(text) {
  if (!text || typeof text !== "string") return 0;
  let count = 0;
  let lineStart = 0;
  const len = text.length;
  for (let i = 0; i < len; i++) {
    if (text.charCodeAt(i) === 10) {
      if (i > lineStart && !(i === lineStart + 1 && text.charCodeAt(lineStart) === 13)) {
        count++;
      }
      lineStart = i + 1;
    }
  }
  if (lineStart < len && !(len === lineStart + 1 && text.charCodeAt(lineStart) === 13)) {
    count++;
  }
  return count;
}

/**
 * Lightweight version tracker for DOM mutations and scroll/viewport changes so background
 * polling timers (`chenk`, `scanClickTriggerElements`, `scanGestureElements`) can skip
 * full-document scans when nothing relevant changed.
 */
export function createActivityVersionTracker() {
  let domVersion = 1;
  let viewportVersion = 1;
  return {
    get domVersion() {
      return domVersion;
    },
    get viewportVersion() {
      return viewportVersion;
    },
    bumpDom() {
      domVersion = (domVersion + 1) | 0 || 1;
      return domVersion;
    },
    bumpViewport() {
      viewportVersion = (viewportVersion + 1) | 0 || 1;
      return viewportVersion;
    }
  };
}

/**
 * Extracts the raw Base64 payload after a `data:...;base64,` prefix in O(1) header scan
 * without allocating multi-megabyte `split(",")` array copies.
 */
export function extractBase64Payload(input) {
  if (typeof input !== "string" || input.length === 0) return "";
  const searchLimit = Math.min(input.length, 160);
  for (let i = 0; i < searchLimit; i++) {
    if (input.charCodeAt(i) === 44) {
      return input.slice(i + 1);
    }
  }
  return input;
}

/**
 * Decodes a `data:` URL or Base64 string into an `ArrayBuffer` without multi-MB
 * synchronous `window.atob` + `charCodeAt` main-thread stalls:
 * 1. Uses native C++ SIMD `Uint8Array.fromBase64` when available (Chrome 140+, Node 24+).
 * 2. Otherwise uses off-main-thread native `fetch(dataUrl).then(r => r.arrayBuffer())`.
 * 3. Falls back to `fallbackDecode(base64)` in restricted/mocked environments.
 */
export async function decodeDataUrlOrBase64ToArrayBuffer(
  input,
  fallbackDecode = null,
  fetchImpl = globalThis.fetch
) {
  if (!input) return new ArrayBuffer(0);
  if (input instanceof ArrayBuffer) return input;
  if (ArrayBuffer.isView(input)) {
    if (input.byteOffset === 0 && input.byteLength === input.buffer.byteLength) {
      return input.buffer;
    }
    return input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength);
  }
  if (typeof input !== "string") return new ArrayBuffer(0);
  const base64 = extractBase64Payload(input);
  if (typeof Uint8Array.fromBase64 === "function") {
    try {
      return Uint8Array.fromBase64(base64).buffer;
    } catch (_) {
    }
  }
  if (typeof Buffer === "function" && typeof Buffer.from === "function") {
    try {
      const buf = Buffer.from(base64, "base64");
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    } catch (_) {
    }
  }
  if (typeof fetchImpl === "function" && input.startsWith("data:")) {
    try {
      const res = await fetchImpl(input);
      if (res && res.ok && typeof res.arrayBuffer === "function") {
        return await res.arrayBuffer();
      }
    } catch (_) {
    }
  }
  if (typeof fallbackDecode === "function") {
    return fallbackDecode(base64);
  }
  const bin = typeof globalThis.atob === "function"
    ? globalThis.atob(base64)
    : Buffer.from(base64, "base64").toString("binary");
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out.buffer;
}

/**
 * Synchronously converts a large `data:image/...;base64,...` URL into a lightweight
 * `blob:` ObjectURL (~60 chars) using native C++ `Uint8Array.fromBase64` when supported,
 * avoiding multi-MB `src="data:..."` DOM attribute copies and main-thread URL re-parsing.
 */
export function tryCreateBlobUrlFromDataUrlSync(
  dataUrl,
  urlApi = globalThis.URL,
  minLength = 4096
) {
  const hasNativeBase64 =
    typeof Uint8Array.fromBase64 === "function" ||
    (typeof Buffer === "function" && typeof Buffer.from === "function");
  if (
    typeof dataUrl !== "string" ||
    dataUrl.length < minLength ||
    !dataUrl.startsWith("data:") ||
    typeof Blob !== "function" ||
    typeof urlApi?.createObjectURL !== "function" ||
    !hasNativeBase64
  ) {
    return null;
  }
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx <= 5 || commaIdx > 160) return null;
  const header = dataUrl.slice(5, commaIdx);
  if (!header.includes(";base64")) return null;
  const semiIdx = header.indexOf(";");
  const mime = (semiIdx !== -1 ? header.slice(0, semiIdx) : header) || "image/png";
  try {
    const raw = dataUrl.slice(commaIdx + 1);
    const bytes = typeof Uint8Array.fromBase64 === "function"
      ? Uint8Array.fromBase64(raw)
      : Buffer.from(raw, "base64");
    return urlApi.createObjectURL(new Blob([bytes], { type: mime }));
  } catch (_) {
    return null;
  }
}

/**
 * Fast pre-check before running expensive multi-pass `<thinking>` regexes on every
 * `STREAM_TOKEN_RECEIVED` tick: returns false until at least one complete `startTag...endTag`
 * pair exists in the accumulated stream text.
 */
export function shouldParseStreamPregen(text, startTag, endTag) {
  if (!text || typeof text !== "string" || !startTag || !endTag) return false;
  const firstStart = text.indexOf(startTag);
  if (firstStart === -1) return false;
  const firstEnd = text.indexOf(endTag, firstStart + startTag.length);
  return firstEnd !== -1;
}

/**
 * Leading + trailing throttle so high-frequency events (like `STREAM_TOKEN_RECEIVED`)
 * coalesce into bounded intervals without dropping the final state.
 */
export function createTrailingThrottle(
  fn,
  intervalMs = 120,
  {
    now = Date.now,
    setTimer = globalThis.setTimeout,
    clearTimer = globalThis.clearTimeout
  } = {}
) {
  let lastInvokeAt = 0;
  let timerId = null;
  let hasPending = false;
  let latestArg;

  const invoke = (ts) => {
    lastInvokeAt = ts;
    hasPending = false;
    const arg = latestArg;
    latestArg = undefined;
    fn(arg);
  };

  const throttled = (arg) => {
    latestArg = arg;
    const current = now();
    const elapsed = current - lastInvokeAt;
    if (lastInvokeAt === 0 || elapsed >= intervalMs) {
      if (timerId !== null) {
        clearTimer(timerId);
        timerId = null;
      }
      invoke(current);
      return;
    }
    hasPending = true;
    if (timerId === null) {
      const wait = Math.max(1, intervalMs - elapsed);
      timerId = setTimer(() => {
        timerId = null;
        if (hasPending) {
          invoke(now());
        }
      }, wait);
    }
  };

  throttled.flush = () => {
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
    if (hasPending) {
      invoke(now());
    }
  };

  throttled.cancel = () => {
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
    hasPending = false;
    latestArg = undefined;
  };

  return throttled;
}

/**
 * Selects the largest non-directory file entry from a JSZip archive using uncompressed
 * header metadata (`entry._data.uncompressedSize`) first, falling back to `uint8array`
 * instead of decompressing and Base64-encoding every file in the ZIP.
 */
export async function selectLargestZipMediaEntry(fileEntries, onEntrySize = null) {
  if (!Array.isArray(fileEntries) || fileEntries.length === 0) return null;
  let largestEntry = null;
  let largestBytes = null;
  let maxSizeBytes = -1;

  for (const entry of fileEntries) {
    if (!entry || entry.dir) continue;
    try {
      const metaSize = entry?._data?.uncompressedSize;
      let entrySize = -1;
      let decodedBytes = null;
      if (typeof metaSize === "number" && Number.isFinite(metaSize) && metaSize >= 0) {
        entrySize = metaSize;
      } else {
        const u8 = await entry.async("uint8array");
        decodedBytes = u8;
        entrySize = u8.byteLength;
      }
      if (typeof onEntrySize === "function") {
        onEntrySize(entry, entrySize, null);
      }
      if (entrySize > maxSizeBytes) {
        maxSizeBytes = entrySize;
        largestEntry = entry;
        largestBytes = decodedBytes;
      }
    } catch (err) {
      if (typeof onEntrySize === "function") {
        onEntrySize(entry, -1, err);
      }
    }
  }

  if (!largestEntry) return null;
  return {
    entry: largestEntry,
    sizeBytes: maxSizeBytes,
    bytes: largestBytes
  };
}

/**
 * Builds an O(1) collision-resistant cache key for multi-megabyte Base64 reference images.
 */
export function buildFastPayloadKey(input, variant = "") {
  if (typeof input !== "string" || input.length === 0) return `${variant}:0:empty`;
  const len = input.length;
  let hash = 2166136261 >>> 0;
  const samples = Math.min(len, 512);
  const step = Math.max(1, Math.floor(len / samples));
  for (let i = 0; i < len; i += step) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  const head = input.slice(0, 32);
  const midStart = Math.max(0, (len >> 1) - 16);
  const mid = input.slice(midStart, midStart + 32);
  const tail = input.slice(Math.max(0, len - 32));
  return `${variant}:${len}:${hash.toString(16)}:${head}:${mid}:${tail}`;
}

/**
 * Bounded LRU cache with in-flight Promise deduplication for scaled reference images.
 */
export function createReferenceImageCache(maxEntries = 12) {
  const cache = new Map();
  const inFlight = new Map();
  const limit = Math.max(1, maxEntries | 0);
  return {
    get size() {
      return cache.size;
    },
    get(key) {
      if (!cache.has(key)) return undefined;
      const val = cache.get(key);
      cache.delete(key);
      cache.set(key, val);
      return val;
    },
    set(key, value) {
      if (cache.has(key)) cache.delete(key);
      cache.set(key, value);
      while (cache.size > limit) {
        const oldestKey = cache.keys().next().value;
        cache.delete(oldestKey);
      }
      return value;
    },
    async getOrCompute(key, computeFn) {
      const hit = this.get(key);
      if (hit !== undefined) return hit;
      if (inFlight.has(key)) return inFlight.get(key);
      const promise = Promise.resolve()
        .then(() => computeFn())
        .then(
          (result) => {
            inFlight.delete(key);
            if (typeof result === "string" && result.length > 0) {
              this.set(key, result);
            }
            return result;
          },
          (err) => {
            inFlight.delete(key);
            throw err;
          }
        );
      inFlight.set(key, promise);
      return promise;
    },
    clear() {
      cache.clear();
      inFlight.clear();
    }
  };
}

/**
 * Logs immediately on status transitions (e.g. QUEUED -> RUNNING) and throttles
 * identical polling status messages to once every `repeatEvery` polls.
 */
export function createPollingStatusLogGate(repeatEvery = 5) {
  let lastStatus = null;
  let sameStatusCount = 0;
  const interval = Math.max(1, repeatEvery | 0);
  return {
    shouldLog(status) {
      const normalized = status || "QUEUED";
      if (normalized !== lastStatus) {
        lastStatus = normalized;
        sameStatusCount = 0;
        return true;
      }
      sameStatusCount++;
      return sameStatusCount % interval === 0;
    }
  };
}
