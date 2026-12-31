import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {
  extractBase64Payload,
  decodeDataUrlOrBase64ToArrayBuffer,
  tryCreateBlobUrlFromDataUrlSync,
  shouldParseStreamPregen,
  createTrailingThrottle,
  selectLargestZipMediaEntry,
  buildFastPayloadKey,
  createReferenceImageCache,
  createPollingStatusLogGate,
} from '../perf-helpers.mjs';

const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');

function sliceBetween(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `Expected start marker in index.js: ${startMarker}`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `Expected end marker after ${startMarker}: ${endMarker}`);
  return source.slice(start, end);
}

test('extractBase64Payload & decodeDataUrlOrBase64ToArrayBuffer decode without split() copies', async () => {
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
  const rawB64 = Buffer.from(bytes).toString('base64');
  const dataUrl = `data:image/png;base64,${rawB64}`;

  assert.equal(extractBase64Payload(dataUrl), rawB64);
  assert.equal(extractBase64Payload(rawB64), rawB64);

  const decodedFromDataUrl = await decodeDataUrlOrBase64ToArrayBuffer(dataUrl);
  assert.deepEqual(Array.from(new Uint8Array(decodedFromDataUrl)), Array.from(bytes));

  const decodedFromRaw = await decodeDataUrlOrBase64ToArrayBuffer(rawB64);
  assert.deepEqual(Array.from(new Uint8Array(decodedFromRaw)), Array.from(bytes));
});

test('tryCreateBlobUrlFromDataUrlSync converts large data:image URLs to compact blob: URLs', () => {
  const payload = Buffer.alloc(4096, 0xab).toString('base64');
  const largeDataUrl = `data:image/png;base64,${payload}`;
  let createdBlob = null;
  const mockUrlApi = {
    createObjectURL(blob) {
      createdBlob = blob;
      return 'blob:http://127.0.0.1:8000/mock-image-1';
    },
  };

  const blobUrl = tryCreateBlobUrlFromDataUrlSync(largeDataUrl, mockUrlApi, 1024);
  assert.equal(blobUrl, 'blob:http://127.0.0.1:8000/mock-image-1');
  assert.ok(createdBlob instanceof Blob);
  assert.equal(createdBlob.size, 4096);
  assert.equal(createdBlob.type, 'image/png');

  assert.equal(
    tryCreateBlobUrlFromDataUrlSync('data:image/png;base64,AAAA', mockUrlApi, 1024),
    null,
    'tiny placeholder data URLs below threshold stay inline'
  );
});

test('shouldParseStreamPregen & createTrailingThrottle eliminate O(N^2) per-token regex churn', () => {
  assert.equal(shouldParseStreamPregen('<thinking>long chain...', 'image###', '###'), false);
  assert.equal(shouldParseStreamPregen('narrative image###1girl, incomplete', 'image###', '###'), false);
  assert.equal(shouldParseStreamPregen('narrative image###1girl, smile### after', 'image###', '###'), true);

  let nowMs = 1000;
  let pendingCb = null;
  const observed = [];
  const throttled = createTrailingThrottle((val) => observed.push(val), 120, {
    now: () => nowMs,
    setTimer: (cb) => {
      pendingCb = cb;
      return 1;
    },
    clearTimer: () => {
      pendingCb = null;
    },
  });

  throttled('tok-1');
  assert.deepEqual(observed, ['tok-1']);

  nowMs = 1020;
  throttled('tok-2');
  nowMs = 1050;
  throttled('tok-3');
  nowMs = 1090;
  throttled('tok-4');
  assert.deepEqual(observed, ['tok-1'], 'tokens within 120ms window coalesce');
  assert.equal(typeof pendingCb, 'function');

  nowMs = 1125;
  pendingCb();
  assert.deepEqual(observed, ['tok-1', 'tok-4'], 'trailing tick processes latest accumulated text once');
});

test('selectLargestZipMediaEntry inspects header metadata without decompressing every ZIP entry', async () => {
  let asyncCalls = 0;
  const makeEntry = (name, uncompressedSize, payloadByte) => ({
    name,
    dir: false,
    _data: { uncompressedSize },
    async: async (type) => {
      asyncCalls++;
      assert.notEqual(type, 'base64', 'must not base64-encode every candidate entry');
      return new Uint8Array(uncompressedSize).fill(payloadByte);
    },
  });

  const entries = [
    makeEntry('files/meta.json', 240, 1),
    makeEntry('files/preview.jpg', 48_000, 2),
    makeEntry('files/main_output.png', 3_600_000, 3),
    makeEntry('files/thumb.webp', 12_000, 4),
  ];

  const picked = await selectLargestZipMediaEntry(entries);
  assert.equal(picked.entry.name, 'files/main_output.png');
  assert.equal(picked.sizeBytes, 3_600_000);
  assert.equal(asyncCalls, 0, 'selection by JSZip _data.uncompressedSize must decompress 0 entries');
});

test('createReferenceImageCache & createPollingStatusLogGate deduplicate repeated work', async () => {
  const refCache = createReferenceImageCache(2);
  let computeCount = 0;
  const sampleA = 'A'.repeat(20_000) + '1';
  const sampleB = 'A'.repeat(20_000) + '2';
  const keyA = buildFastPayloadKey(sampleA, 'd');
  const keyB = buildFastPayloadKey(sampleB, 'd');
  assert.notEqual(keyA, keyB, 'fast payload key must distinguish same-length base64 strings');

  const [r1, r2] = await Promise.all([
    refCache.getOrCompute(keyA, async () => {
      computeCount++;
      return 'scaled-A';
    }),
    refCache.getOrCompute(keyA, async () => {
      computeCount++;
      return 'scaled-A';
    }),
  ]);
  assert.equal(r1, 'scaled-A');
  assert.equal(r2, 'scaled-A');
  assert.equal(computeCount, 1, 'concurrent + cached reference image scaling runs once');

  const gate = createPollingStatusLogGate(5);
  const logged = [];
  for (const st of ['QUEUED', 'QUEUED', 'RUNNING', 'RUNNING', 'RUNNING', 'RUNNING', 'RUNNING', 'RUNNING']) {
    if (gate.shouldLog(st)) logged.push(st);
  }
  assert.deepEqual(
    logged,
    ['QUEUED', 'RUNNING', 'RUNNING'],
    'logs immediately on QUEUED and transition to RUNNING, then throttles every 5 identical polls'
  );
});

test('production createAndShowImage drops dead data-full-src attribute and uses blob: URL', () => {
  assert.ok(
    !source.includes('dataset.fullSrc'),
    'dead multi-MB data-full-src DOM attribute must be removed from createAndShowImage'
  );

  const snippet = sliceBetween(
    'function createAndShowImage(',
    'var _showImagePreview,'
  );
  const revokedUrls = [];
  let nextBlobId = 0;
  const mockUrl = {
    createObjectURL: () => `blob:http://127.0.0.1:8000/generated-${++nextBlobId}`,
    revokeObjectURL: (u) => revokedUrls.push(u),
  };

  const makeEl = (tag) => ({
    tagName: tag.toUpperCase(),
    style: { setProperty() {} },
    dataset: {},
    children: [],
    appendChild(child) {
      this.children.push(child);
    },
    addEventListener() {},
    removeAttribute() {},
    setAttribute() {},
  });

  const mockDoc = {
    defaultView: { URL: mockUrl },
    createElement: makeEl,
  };

  const oldMedia = { dataset: { blobUrl: 'blob:http://127.0.0.1:8000/old-blob' } };
  let mountedChild = null;
  const container = {
    ownerDocument: mockDoc,
    querySelectorAll: (sel) => (sel === '[data-blob-url]' ? [oldMedia] : []),
    replaceChildren(node) {
      mountedChild = node;
    },
  };

  const ctx = vm.createContext({
    Blob,
    Uint8Array,
    URL: mockUrl,
    window: { URL: mockUrl },
    tryCreateBlobUrlFromDataUrlSync,
    _dataUrlToBlob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
    extensionName: 'st-chatu8',
    extension_settings56: { 'st-chatu8': { collapseImage: 'false' } },
  });
  vm.runInContext(snippet, ctx);

  const largeDataUrl = 'data:image/png;base64,' + Buffer.alloc(4096, 7).toString('base64');
  ctx.createAndShowImage(container, largeDataUrl, 'alt', null, '');

  assert.deepEqual(revokedUrls, ['blob:http://127.0.0.1:8000/old-blob'], 'previous blob URL in container is revoked');
  const imgEl = mountedChild.children[0];
  assert.equal(imgEl.src, 'blob:http://127.0.0.1:8000/generated-1');
  assert.equal(imgEl.dataset.fullSrc, undefined);
  imgEl._chatu8SelectedSrc = '/user/images/selected.png';
  imgEl.getAttribute = name => imgEl[name];
  mountedChild._mountChatImage();
  assert.equal(imgEl.src, '/user/images/selected.png', 'expanding keeps the newly selected image');
});

test('production getItemImg supports existsOnly and preferUrl without multi-MB base64 conversion', async () => {
  const snippet = sliceBetween(
    'async function getItemImg(',
    'var _deferredStegoTimer ='
  );
  let fetchCalls = 0;
  let dbReadCalls = 0;
  let b64Calls = 0;

  const entriesByMd5 = {
    'md5-server': {
      currentIndex: 0,
      images: [{ source: 'server', path: 'user/images/chatu8/sample.png', isVideo: false, format: 'png' }],
    },
    'md5-db': {
      currentIndex: 0,
      images: [{ source: 'db', uuid: 'uuid-1', isVideo: false, format: 'png' }],
    },
  };

  const ctx = vm.createContext({
    Blob,
    URL: { createObjectURL: () => 'blob:http://127.0.0.1:8000/db-fast-url' },
    window: { URL: { createObjectURL: () => 'blob:http://127.0.0.1:8000/db-fast-url' } },
    console: { log() {}, warn() {}, error() {} },
    extensionName: 'st-chatu8',
    extension_settings: { 'st-chatu8': { jiuguanStorage: {} } },
    ensureCryptoLib: async () => ({ MD5: (t) => ({ toString: () => t }) }),
    getMetadata: async () => ({}),
    getMergedAndSortedImages: async (md5) => entriesByMd5[md5] || { currentIndex: 0, images: [] },
    syncIndexToStorage: async () => {},
    fetch: async () => {
      fetchCalls++;
      throw new Error('should not fetch in existsOnly / preferUrl');
    },
    blobToBase64: async () => {
      b64Calls++;
      return 'data:image/png;base64,xxx';
    },
    storeReadOnly: async () => {
      dbReadCalls++;
      return { data: new Uint8Array([1, 2, 3, 4]).buffer };
    },
    formatToMimeType: () => 'image/png',
    detectMimeFromBuffer: () => 'image/png',
    arrayBufferToBase64: () => {
      b64Calls++;
      return 'AQIDBA==';
    },
  });
  vm.runInContext(snippet, ctx);

  const [serverExists] = await ctx.getItemImg('md5-server', null, { existsOnly: true });
  assert.equal(serverExists, true);
  assert.equal(fetchCalls, 0);

  const [dbExists] = await ctx.getItemImg('md5-db', null, { existsOnly: true });
  assert.equal(dbExists, true);
  assert.equal(dbReadCalls, 0, 'existsOnly must not read multi-MB ArrayBuffer from IndexedDB');

  const [serverUrl] = await ctx.getItemImg('md5-server', null, { preferUrl: true });
  assert.equal(serverUrl, 'user/images/chatu8/sample.png');
  assert.equal(fetchCalls, 0, 'preferUrl on server entry returns static path directly');

  const [dbUrl] = await ctx.getItemImg('md5-db', null, { preferUrl: true });
  assert.equal(dbUrl, 'blob:http://127.0.0.1:8000/db-fast-url');
  assert.equal(b64Calls, 0, 'preferUrl on IndexedDB entry avoids synchronous arrayBufferToBase64');
});

test('production setItemImg reuses decoded ArrayBuffer in tail and coalesces burst stego uploads', async () => {
  const snippet = sliceBetween(
    'var _deferredStegoTimer = null;',
    'function awaitIdbRequest('
  );
  let decodeCalls = 0;
  let stegoUpdates = 0;
  let pendingTailJobs = false;
  const metadataStore = {};

  const ctx = vm.createContext({
    Object,
    Date,
    Error,
    Promise,
    setTimeout,
    clearTimeout,
    window: { token: 't', imagesid: {} },
    console: { log() {}, warn() {}, error() {} },
    _tailState: { flushing: false },
    extensionName: 'st-chatu8',
    extension_settings: { 'st-chatu8': { jiuguanchucun: 'false', jiuguanStorage: {} } },
    isTailEnabled: () => true,
    tailStep: async () => {},
    hasPendingTailJob: () => pendingTailJobs,
    extractBase64Payload,
    decodeDataUrlOrBase64ToArrayBuffer: async (input) => {
      decodeCalls++;
      return decodeDataUrlOrBase64ToArrayBuffer(input);
    },
    base64ToArrayBuffer: () => {
      throw new Error('sync fallback should not be needed');
    },
    base64ByteLength: () => 8,
    CryptoJS: { MD5: (s) => ({ toString: () => `md5_${s}` }) },
    generateUUID: (() => {
      let n = 0;
      return () => `u_${++n}`;
    })(),
    createThumbnailFromBuffer: async (buf) => {
      assert.ok(buf instanceof ArrayBuffer && buf.byteLength === 4);
      return new Blob([new Uint8Array([9, 9])]);
    },
    blobToBase64: async () => 'data:image/jpeg;base64,CQk=',
    storeReadWrite: async () => {},
    getMetadata: async () => metadataStore,
    setMetadata: async () => {},
    getMergedAndSortedImages: async (md5) => ({
      images: (metadataStore[md5]?.images || ctx.extension_settings['st-chatu8'].jiuguanStorage[md5]?.images || []),
    }),
    syncIndexToStorage: async () => {},
    scheduleSettingsSave: () => {},
    flushSettingsSave: () => {},
    getRequestHeaders: () => ({}),
    fetch: async () => ({ ok: true, json: async () => ({ path: 'user/images/chatu8/out.png' }) }),
    updateStegoImage: async () => {
      stegoUpdates++;
    },
    tailEnqueue: (_name, fn) => {
      ctx._lastTailFn = fn;
      return 1;
    },
  });
  vm.runInContext(snippet, ctx);

  const sampleDataUrl = 'data:image/png;base64,' + Buffer.from([1, 2, 3, 4]).toString('base64');
  await ctx.setItemImg('tag-1', sampleDataUrl, { format: 'png' });
  assert.equal(decodeCalls, 1, 'front phase decodes once');
  await ctx._lastTailFn({ signal: null });
  assert.equal(decodeCalls, 1, 'tail phase reuses front ArrayBuffer with 0 extra base64 decodes');

  // Switch to server mode and verify burst coalescing across queued tail jobs
  ctx.extension_settings['st-chatu8'].jiuguanchucun = 'true';
  await ctx.setItemImg('tag-s1', sampleDataUrl, { format: 'png' });
  const tail1 = ctx._lastTailFn;
  await ctx.setItemImg('tag-s2', sampleDataUrl, { format: 'png' });
  const tail2 = ctx._lastTailFn;

  pendingTailJobs = true;
  await tail1({ signal: null });
  assert.equal(stegoUpdates, 0, 'intermediate tail job defers updateStegoImage when another tail job is queued');

  pendingTailJobs = false;
  await tail2({ signal: null });
  assert.equal(stegoUpdates, 1, 'final tail job in burst flushes updateStegoImage once');
});

test('production initTaskManager and FAB video listeners avoid hidden DOM & non-passive scroll stalls', () => {
  const tmSnippet = sliceBetween(
    'function initTaskManager(settingsModal) {',
    'function updateTaskManagerView()'
  );
  let subscribedCb = null;
  let renderCalls = 0;
  let logVisible = false;
  const tmCtx = vm.createContext({
    console: { log() {} },
    taskQueue: { subscribe: (cb) => { subscribedCb = cb; } },
    isChatu8TabVisible: (tab) => tab === 'log' && logVisible,
    renderTaskList: () => { renderCalls++; },
    updateStats: () => {},
    syncTaskDurationTimer: () => {},
    handleCancelAll: () => {},
    handleClearCompleted: () => {},
  });
  vm.runInContext(tmSnippet, tmCtx);
  tmCtx.initTaskManager({ find: () => ({ on: () => {} }) });

  subscribedCb([{ id: '1', status: 'running' }]);
  assert.equal(renderCalls, 0, 'closed log tab skips TaskManager innerHTML rebuild during generation');
  logVisible = true;
  subscribedCb([{ id: '1', status: 'running' }]);
  assert.equal(renderCalls, 1, 'open log tab renders TaskManager normally');

  assert.ok(
    source.includes('window.__chatu8SyncFabVideoDocListeners = syncFabVideoDocListeners;'),
    'FAB must dynamically bind/unbind non-passive document touchstart listener only in video mode'
  );
  const rkcSnippet = sliceBetween(
    'function recordKeyConsumption(',
    'function getKeyConsumptionStats('
  );
  assert.ok(
    rkcSnippet.includes('scheduleSettingsSave("stats");') && !rkcSnippet.includes('saveSettingsDebounced28();'),
    'recordKeyConsumption must coalesce saves via scheduleSettingsSave'
  );
});
