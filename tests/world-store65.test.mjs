import assert from 'node:assert/strict';
import test from 'node:test';
import { store } from '../web/src/world-store.ts';

// IndexedDB fires blocked, then success when the other connection closes.
// Reproduce the event order without needing two actual browser tabs.
function storage() {
  const request = {};
  const database = {
    closed: 0, transactions: 0,
    data: 'newer world',
    close() { this.closed++; },
    createObjectStore() {},
    transaction(name, mode) {
      this.transactions++;
      const tx = {
        objectStore: () => ({
          put: value => { this.data = value; return {result: 'main'}; },
          get: () => ({result: this.data}),
        }),
      };
      database.tx = tx;
      return tx;
    },
  };
  globalThis.indexedDB = { open: () => request };
  return {
    request, database,
    success() { request.result = database; request.onsuccess(); },
  };
}

test('a blocked save cannot later replace a newer world after rejection', async () => {
  const f = storage();
  try {
    const pending = store('readwrite', s => s.put('stale world', 'main'));
    f.request.onblocked();
    await assert.rejects(pending, /Хранилище занято/);
    f.success();
    assert.equal(f.database.data, 'newer world');
    assert.equal(f.database.transactions, 0);
    assert.equal(f.database.closed, 1);
  } finally { delete globalThis.indexedDB; }
});

test('normal save and load settle only when the transaction completes', async () => {
  const f = storage();
  try {
    let settled = false;
    const write = store('readwrite', s => s.put('world', 'main')).then(x => {
      settled = true; return x;
    });
    f.success();
    await Promise.resolve();
    assert.equal(settled, false);
    f.database.tx.oncomplete();
    assert.equal(await write, 'main');
    assert.equal(f.database.closed, 1);
    const read = store('readonly', s => s.get('main'));
    f.success();
    f.database.tx.oncomplete();
    assert.equal(await read, 'world');
    assert.equal(f.database.closed, 2);
  } finally { delete globalThis.indexedDB; }
});

test('a blocked upgrade is aborted if the original request was abandoned', async () => {
  const f = storage();
  try {
    const pending = store('readonly', s => s.get('main'));
    f.request.onblocked();
    await assert.rejects(pending, /Хранилище занято/);
    let aborted = false;
    f.request.transaction = {abort() { aborted = true; }};
    f.request.result = f.database;
    f.request.onupgradeneeded();
    assert.equal(aborted, true);
    assert.equal(f.database.transactions, 0);
  } finally { delete globalThis.indexedDB; }
});

test('a new database version closes the active connection', async () => {
  const f = storage();
  try {
    const pending = store('readonly', s => s.get('main'));
    f.success();
    f.database.onversionchange();
    assert.equal(f.database.closed, 1);
    f.database.tx.oncomplete();
    assert.equal(await pending, 'newer world');
  } finally { delete globalThis.indexedDB; }
});
