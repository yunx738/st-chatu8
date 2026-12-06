/**
 * Startup & runtime performance helpers for st-chatu8.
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
