import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {
  CHATU8_ASSET_VERSION,
  isChatu8ModalVisible,
  isChatu8TabVisible,
  collectBoundSettingElements,
  dedupeCandidateServerPaths,
  countNonEmptyLines,
  createActivityVersionTracker,
} from '../perf-helpers.mjs';

const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');

function sliceBetween(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `Expected start marker in index.js: ${startMarker}`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `Expected end marker after ${startMarker}: ${endMarker}`);
  return source.slice(start, end);
}

test('isChatu8ModalVisible & isChatu8TabVisible avoid getComputedStyle when modal has inline display:none', () => {
  let computedCalls = 0;
  const elements = new Map([
    ['ch-settings-modal', { style: { display: 'none' } }],
    ['st-chatu8-tab-log', { classList: { contains: (cls) => cls === 'active' } }],
  ]);
  const doc = { getElementById: (id) => elements.get(id) || null };
  const win = {
    getComputedStyle: () => {
      computedCalls++;
      return { display: 'none' };
    },
  };

  assert.equal(isChatu8ModalVisible(doc, win), false);
  assert.equal(isChatu8TabVisible('log', doc, win), false);
  assert.equal(computedCalls, 0, 'closed inline display:none must not trigger getComputedStyle');

  elements.get('ch-settings-modal').style.display = 'grid';
  assert.equal(isChatu8ModalVisible(doc, win), true);
  assert.equal(isChatu8TabVisible('log', doc, win), true);
  assert.equal(isChatu8TabVisible('novelai', doc, win), false);
  assert.equal(computedCalls, 0);

  elements.get('ch-settings-modal').style.display = '';
  assert.equal(isChatu8ModalVisible(doc, win), false);
  assert.equal(computedCalls, 1, 'empty inline display falls back to getComputedStyle');
});

test('collectBoundSettingElements resolves IDs in O(1) without querySelectorAll', () => {
  let qsaCalls = 0;
  const baseEl = { id: 'fixedPrompt', type: 'textarea', tagName: 'TEXTAREA' };
  const comfyEl = { id: 'fixedPrompt_comfyui', type: 'textarea', tagName: 'TEXTAREA' };
  const naiEl = { id: 'fixedPrompt_novelai', type: 'textarea', tagName: 'TEXTAREA' };
  const byId = new Map([
    ['fixedPrompt', baseEl],
    ['fixedPrompt_comfyui', comfyEl],
    ['fixedPrompt_novelai', naiEl],
  ]);
  const doc = {
    getElementById: (id) => byId.get(id) || null,
    querySelectorAll: () => {
      qsaCalls++;
      return [];
    },
  };
  const modes = ['sd', 'comfyui', 'novelai', 'banana'];
  const getSuffix = (m) => (m === 'sd' ? '' : `_${m}`);

  const matched = collectBoundSettingElements('fixedPrompt', modes, getSuffix, doc);
  assert.deepEqual(matched, [baseEl, comfyEl, naiEl]);
  assert.equal(qsaCalls, 0);
});

test('dedupeCandidateServerPaths collapses duplicate root-relative and relative URLs', () => {
  const raw = [
    '/characters/chatu8_config/log_session_index.png',
    'characters/chatu8_config/log_session_index.png',
    '/user/images/chatu8_config/log_session_index.png',
    'user/images/chatu8_config/log_session_index.png',
  ];
  const deduped = dedupeCandidateServerPaths(raw, 'http://127.0.0.1:8000/');
  assert.deepEqual(deduped, [
    '/characters/chatu8_config/log_session_index.png',
    '/user/images/chatu8_config/log_session_index.png',
  ]);
});

test('countNonEmptyLines matches split/filter semantics without substring array allocation', () => {
  const cases = [
    '',
    '\n\n\r\n',
    '[t1] a\n',
    '[t1] a\n[t2] b\n\n[t3] c',
    '[t1] a\r\n[t2] b\r\n',
    'line\n'.repeat(2500),
  ];
  for (const sample of cases) {
    const expected = sample.split(/\r?\n/).filter(Boolean).length;
    assert.equal(countNonEmptyLines(sample), expected);
  }
});

test('createActivityVersionTracker tracks DOM and viewport versions independently', () => {
  const tracker = createActivityVersionTracker();
  assert.equal(tracker.domVersion, 1);
  assert.equal(tracker.viewportVersion, 1);
  assert.equal(tracker.bumpDom(), 2);
  assert.equal(tracker.viewportVersion, 1);
  assert.equal(tracker.bumpViewport(), 2);
  assert.equal(tracker.domVersion, 2);
});

test('production bundle wires startup & runtime optimizations cleanly', () => {
  assert.match(source, /from "\.\/perf-helpers\.mjs";/);
  assert.ok(
    !source.includes('setTimeout(debouncedUpdateTokens, 200);'),
    'unconditional NovelAI startup tokenizer timers must be removed'
  );
  assert.ok(
    source.includes('collectBoundSettingElements(key, generationTabs3, getSuffix, document)'),
    'initUI allIDs loop must use direct ID collection instead of Sizzle comma selectors'
  );
  assert.ok(
    source.includes('fetch(absoluteScriptSrc, { cache: "default" })'),
    'loadIsolatedUmdLibrary should allow HTTP cache hits for static vendor libraries'
  );
  assert.ok(
    source.includes(`?v=\${CHATU8_ASSET_VERSION}`) && CHATU8_ASSET_VERSION === '3.2.4',
    'loadCSS should use static version query instead of per-boot Date.now() cache busting'
  );
  assert.ok(
    source.includes('await Promise.all([\n  loadJSZip()') || source.includes('await Promise.all([\r\n  loadJSZip()'),
    'JSZip and CryptoJS bootstrap should run concurrently'
  );
});

test('production _getJsonData reads local IndexedDB first without 404 server probes when jiuguanchucun is off', async () => {
  const snippet = sliceBetween(
    'function _getCandidateDirs() {',
    'async function _deleteStorageData('
  );
  const fetchedUrls = [];
  let localPayload = { sessions: ['s1'] };

  const context = vm.createContext({
    Date,
    Set,
    Array,
    JSON,
    console: { log() {}, warn() {}, error() {} },
    _candidateDirsCache: null,
    _candidateDirsCacheTimestamp: 0,
    CANDIDATE_DIRS_CACHE_TTL: 5000,
    extensionName: 'st-chatu8',
    extension_settings2: { 'st-chatu8': { jiuguanchucun: 'false', configImageStorage: {} } },
    dedupeCandidateServerPaths: (paths) => dedupeCandidateServerPaths(paths, 'http://127.0.0.1:8000/'),
    dbReadConfigImage: async () => (localPayload ? { data: 'local-buf' } : null),
    arrayBufferToBase642: () => 'b64',
    base64ToUtf8: () => JSON.stringify(localPayload),
    _tryFetchJsonFromPath: async (url) => {
      fetchedUrls.push(url);
      return null;
    },
    ensureServerStorage: () => ({}),
    scheduleSettingsSave: () => {},
  });
  vm.runInContext(snippet, context);

  const hit = await context._getJsonData('log_session_index');
  assert.deepEqual(hit, { sessions: ['s1'] });
  assert.equal(fetchedUrls.length, 0, 'local IndexedDB hit must issue zero HTTP server probes');

  localPayload = null;
  const miss = await context._getJsonData('missing_key');
  assert.equal(miss, null);
  assert.equal(fetchedUrls.length, 2, 'fallback server probe must deduplicate root-relative and relative paths');
});

test('production addLog skips hidden DOM updates and incrementally tracks entryCount', () => {
  const snippet = sliceBetween(
    'function _flushLogDomUpdate() {',
    'function clearLog() {'
  );
  let logTabVisible = false;
  let textareaWrites = 0;
  const logTextarea = {
    _val: '',
    get value() {
      return this._val;
    },
    set value(v) {
      textareaWrites++;
      this._val = v;
    },
    scrollTop: 0,
    scrollHeight: 120,
  };
  const session = { id: 'sess-1', updatedAt: 0, entryCount: 0 };
  const settingsObj = { log: '' };

  const context = vm.createContext({
    Date,
    Math,
    Number,
    setTimeout,
    clearTimeout,
    _logDomLastUpdate: 0,
    _logDomUpdateTimer: null,
    _logInitialized: true,
    _pendingLogBuffer: [],
    MAX_LOG_STORE_CHARS: 50000,
    LOG_ROLLING_TRIM_TARGET: 40000,
    extensionName: 'st-chatu8',
    extension_settings3: { 'st-chatu8': settingsObj },
    isChatu8TabVisible: (tabId) => tabId === 'log' && logTabVisible,
    countNonEmptyLines,
    document: { getElementById: (id) => (id === 'ch-log-textarea' ? logTextarea : null) },
    _currentLog: '',
    getLog: () => context._currentLog,
    ensureLogStateContainer: () => ({ activeSessionId: 'sess-1', sessions: [session] }),
    updateSessionMeta: (_id, fn) => fn(session),
    getNow: () => 123456,
    schedulePersist: () => {},
  });
  vm.runInContext(snippet, context);

  context.addLog('startup step 1');
  context.addLog('startup step 2');
  assert.equal(session.entryCount, 2);
  assert.equal(settingsObj.log, '', 'runtime logs are not copied back into Tavern settings');
  assert.equal(textareaWrites, 0, 'hidden log tab must not rewrite textarea DOM');

  logTabVisible = true;
  context.scheduleLogDomUpdate(true);
  assert.equal(textareaWrites, 1);
  assert.match(logTextarea.value, /startup step 2/);
});

test('production chenk and style helpers skip redundant work when nothing changed', async () => {
  const btnSnippet = sliceBetween(
    'var _lastButtonStyleSignature = "";',
    'var init_buttonstyle ='
  );
  let textContentAssignments = 0;
  const styleNode = {
    id: 'st-chatu8-generate-btn-style',
    _text: '',
    get textContent() {
      return this._text;
    },
    set textContent(v) {
      textContentAssignments++;
      this._text = v;
    },
  };
  const styleCtx = vm.createContext({
    currentButtonStyleCSS: '',
    document: {
      getElementById: () => styleNode,
      createElement: () => styleNode,
      head: { appendChild: () => {} },
    },
  });
  vm.runInContext(btnSnippet, styleCtx);

  styleCtx.applyGenerateButtonStyle('默认', true);
  assert.equal(textContentAssignments, 1);
  styleCtx.applyGenerateButtonStyle('默认', true);
  styleCtx.applyGenerateButtonStyle('默认', true);
  assert.equal(textContentAssignments, 1, 'repeated style application with identical signature must be a no-op');
  styleCtx.applyGenerateButtonStyle('简约白边', false);
  assert.equal(textContentAssignments, 2);

  const chenkSnippet = sliceBetween(
    'var _lastChenkSignature = "";',
    'await Promise.all(['
  );
  const tracker = createActivityVersionTracker();
  let modeCalls = 0;
  let sendBuChecks = 0;
  const settings = { mode: 'runninghub' };
  const chenkCtx = vm.createContext({
    document: { hidden: false },
    extensionName: 'st-chatu8',
    extension_settings119: { 'st-chatu8': settings },
    isPluginEnabled: () => true,
    __chatu8ActivityTracker: tracker,
    checkSendBuClass: () => {
      sendBuChecks++;
      return false;
    },
    replaceWithcomfyui: () => { modeCalls++; },
    replaceWithBanana: () => {},
    replaceWithRunningHub: () => {},
    replaceWithnovelai: () => {},
    replaceWithSd: () => {},
  });
  vm.runInContext(chenkSnippet, chenkCtx);

  await chenkCtx.chenk();
  assert.equal(modeCalls, 1);
  assert.equal(sendBuChecks, 1);

  await chenkCtx.chenk();
  await chenkCtx.chenk();
  assert.equal(modeCalls, 1, 'unchanged DOM/viewport/mode must skip chenk polling work');
  assert.equal(sendBuChecks, 1, 'unchanged state must not even call checkSendBuClass');

  tracker.bumpViewport();
  await chenkCtx.chenk();
  assert.equal(modeCalls, 2, 'scroll/viewport change must allow chenk to process newly visible messages');

  tracker.bumpDom();
  await chenkCtx.chenk();
  assert.equal(modeCalls, 3, 'DOM mutation must allow chenk to process new chat elements');
});

import './image-gen-perf.test.mjs';
