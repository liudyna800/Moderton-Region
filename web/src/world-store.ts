/** Open a short-lived connection for a single world read/write. */
export const store = <T>(type: IDBTransactionMode, act: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => new Promise((ok, no) => {
  const r = indexedDB.open('moderton-region', 1);
  let abandoned = false;
  r.onblocked = () => {
    // IndexedDB can still succeed later, even though the UI already reported
    // failure. Never let that obsolete request silently overwrite a newer save.
    abandoned = true;
    no(new Error('Хранилище занято другой вкладкой'));
  };
  r.onupgradeneeded = () => {
    if (abandoned) { r.transaction?.abort(); return; }
    r.result.createObjectStore('worlds');
  };
  r.onerror = () => no(r.error);
  r.onsuccess = () => {
    const db = r.result;
    if (abandoned) { db.close(); return; }
    db.onversionchange = () => db.close();
    let tx: IDBTransaction | undefined;
    try {
      tx = db.transaction('worlds', type);
      const q = act(tx.objectStore('worlds'));
      const t = tx;
      t.oncomplete = () => { ok(q.result); db.close(); };
      t.onabort = t.onerror = () => { no(t.error ?? q.error); db.close(); };
    } catch (e) {
      // If act queued a partial write before throwing, closing alone would
      // still allow it to commit.
      try { tx?.abort(); } catch { /* already finished */ }
      db.close(); no(e);
    }
  };
});
