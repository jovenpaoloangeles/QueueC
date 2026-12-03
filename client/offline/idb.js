const open = () =>
  new Promise((res, rej) => {
    const r = indexedDB.open("queuec-offline", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });

const tx = async (mode, fn) => {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction("kv", mode);
    const r = fn(t.objectStore("kv"));
    t.oncomplete = () => {
      db.close();
      res(r.result);
    };
    t.onerror = t.onabort = () => rej(t.error);
  });
};

export const idbGet = (key) => tx("readonly", (s) => s.get(key));
export const idbSet = (key, value) => tx("readwrite", (s) => s.put(value, key));
