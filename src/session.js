const sessionKey = 'airchord.session.v1';
const databaseName = 'airchord';
const recordingStore = 'recordings';
let databasePromise;

export function loadSession(fallback = null) {
  try {
    const session = JSON.parse(globalThis.localStorage.getItem(sessionKey));
    if (session && typeof session === 'object' && !Array.isArray(session)) return session;
  } catch {
    // Storage can be disabled or contain an incomplete session.
  }
  return fallback;
}

export function saveSession(session) {
  globalThis.localStorage.setItem(sessionKey, JSON.stringify(session));
}

function openRecordings() {
  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      if (!globalThis.indexedDB) {
        reject(new Error('Le stockage audio local est indisponible.'));
        return;
      }

      const request = indexedDB.open(databaseName, 1);
      let blocked = false;
      request.onupgradeneeded = () => {
        request.result.createObjectStore(recordingStore);
      };
      request.onsuccess = () => {
        const database = request.result;
        if (blocked) {
          database.close();
          return;
        }
        database.onversionchange = () => {
          database.close();
          databasePromise = undefined;
        };
        database.onclose = () => {
          databasePromise = undefined;
        };
        resolve(database);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => {
        blocked = true;
        reject(new Error('Le stockage audio local est utilisé dans un autre onglet.'));
      };
    }).catch((error) => {
      databasePromise = undefined;
      throw error;
    });
  }
  return databasePromise;
}

async function recordingRequest(mode, operation) {
  const database = await openRecordings();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(recordingStore, mode);
    const request = operation(transaction.objectStore(recordingStore));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error || new Error('Le stockage audio a été interrompu.'));
  });
}

export function saveRecording(id, blob) {
  return recordingRequest('readwrite', (store) => store.put(blob, id));
}

export async function loadRecording(id) {
  return (await recordingRequest('readonly', (store) => store.get(id))) ?? null;
}

export function deleteRecording(id) {
  return recordingRequest('readwrite', (store) => store.delete(id));
}
