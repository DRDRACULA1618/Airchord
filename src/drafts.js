const databaseName = 'airchord-drafts';
const draftStore = 'drafts';
const chunkStore = 'chunks';
let databasePromise;

export function tryLockDraft(id) {
  const locks = globalThis.navigator?.locks;
  if (!locks) return Promise.resolve(() => {});

  return new Promise((resolve, reject) => {
    locks.request(`airchord:draft:${id}`, { ifAvailable: true }, (lock) => {
      if (!lock) return resolve(null);

      return new Promise((release) => {
        resolve(release);
      });
    }).catch(reject);
  });
}

function openDraftDatabase() {
  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      if (!globalThis.indexedDB) {
        reject(new Error('Le stockage des brouillons audio est indisponible.'));
        return;
      }

      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => {
        const database = request.result;
        database.createObjectStore(draftStore, { keyPath: 'id' }).createIndex('scope', 'scope');
        database.createObjectStore(chunkStore, { autoIncrement: true }).createIndex('draftId', 'draftId');
      };
      request.onsuccess = () => {
        const database = request.result;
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
    }).catch((error) => {
      databasePromise = undefined;
      throw error;
    });
  }
  return databasePromise;
}

async function withDrafts(mode, operation) {
  const database = await openDraftDatabase();
  return new Promise((resolve, reject) => {
    const options = mode === 'readwrite' ? { durability: 'strict' } : undefined;
    const transaction = database.transaction([draftStore, chunkStore], mode, options);
    const drafts = transaction.objectStore(draftStore);
    const chunks = transaction.objectStore(chunkStore);
    const result = operation(drafts, chunks);
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () => reject(transaction.error || new Error('La sauvegarde du brouillon a été interrompue.'));
  });
}

export function startDraft(metadata) {
  return withDrafts('readwrite', (drafts) => {
    drafts.add({
      ...metadata,
      scope: String(metadata.scope ?? ''),
      createdAt: metadata.createdAt ?? Date.now(),
    });
  });
}

export function appendDraftChunk(id, blob) {
  if (!blob.size) return Promise.resolve();

  return withDrafts('readwrite', (drafts, chunks) => {
    const lookup = drafts.getKey(id);
    lookup.onsuccess = () => {
      if (lookup.result !== undefined) chunks.add({ draftId: id, blob });
    };
  });
}

export function updateDraftTempo(id, tempoMap, timing = {}) {
  const saved = tempoMap.map(({ time, bpm }) => ({ time, bpm }));
  return withDrafts('readwrite', (drafts) => {
    const request = drafts.get(id);
    request.onsuccess = () => {
      if (!request.result) return;
      drafts.put({ ...request.result, tempoMap: saved, ...timing });
    };
  });
}

export function getDrafts(scope) {
  return withDrafts('readonly', (drafts, chunks) => {
    const draftsWithAudio = [];
    const metadata = drafts.index('scope').getAll(String(scope ?? ''));
    metadata.onsuccess = () => {
      const chunkIndex = chunks.index('draftId');
      const newestFirst = metadata.result.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      for (const draft of newestFirst) {
        const audio = chunkIndex.getAll(draft.id);
        audio.onsuccess = () => {
          if (!audio.result.length) return;
          const parts = audio.result.map(({ blob }) => blob);
          const mimeType = draft.mimeType || parts[0].type;
          draftsWithAudio.push({ ...draft, mimeType, blob: new Blob(parts, { type: mimeType }) });
        };
      }
    };
    return draftsWithAudio;
  });
}

export function deleteDraft(id) {
  return withDrafts('readwrite', (drafts, chunks) => {
    drafts.delete(id);
    const chunkKeys = chunks.index('draftId').getAllKeys(id);
    chunkKeys.onsuccess = () => {
      for (const key of chunkKeys.result) chunks.delete(key);
    };
  });
}
