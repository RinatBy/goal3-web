const STORE = 'latest';
let database;

function openDatabase() {
  database ||= new Promise((resolve, reject) => {
    const request = indexedDB.open('goal3-match-checkpoints', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE).createIndex('savedAt', 'savedAt');
    };
    request.onsuccess = () => {
      const db = request.result;
      const expired = IDBKeyRange.upperBound(Date.now() - 10 * 60 * 1000);
      const old = db.transaction(STORE, 'readwrite').objectStore(STORE).index('savedAt').openCursor(expired);
      old.onsuccess = () => {
        if (old.result) {
          old.result.delete();
          old.result.continue();
        }
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch(error => {
    database = null;
    throw error;
  });
  return database;
}

async function transaction(mode, action) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = action(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
  });
}

export function saveLatest(token, snapshot) {
  return transaction('readwrite', store => store.put({...snapshot, savedAt: Date.now()}, token));
}

export function readLatest(token) {
  return transaction('readonly', store => store.get(token));
}

export function discardLatest(token) {
  return transaction('readwrite', store => store.delete(token));
}
