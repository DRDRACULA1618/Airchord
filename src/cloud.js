const syncDelay = 500;
const retryDelays = [1500, 4000, 12000, 30000];
const jsonTimeout = 10000;
const audioTimeout = 90000;

class RequestError extends Error {
  constructor(message, status, data = null) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

async function readJson(response) {
  try {
    return await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

async function fetchData(path, options, readResponse, timeout = jsonTimeout) {
  const { signal, ...init } = options;
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(path, { credentials: 'same-origin', ...init, signal: controller.signal });
    if (!response.ok) {
      const data = await readJson(response);
      const message = [data?.message, data?.error].find((value) => typeof value === 'string');
      throw new RequestError(message || `La requête a échoué (${response.status}).`, response.status, data);
    }
    return await readResponse(response);
  } catch (error) {
    if (error instanceof RequestError) throw error;
    if (controller.signal.aborted) throw new RequestError('La requête a été interrompue.', 0);
    throw new RequestError('Le serveur est inaccessible.', 0);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

export async function request(path, options = {}) {
  const headers = new Headers(options.headers);
  let { body } = options;
  if (body && (Object.getPrototypeOf(body) === Object.prototype || Array.isArray(body))) {
    if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    body = JSON.stringify(body);
  }
  return fetchData(path, { ...options, headers, body }, async (response) => {
    if (response.status === 204) return null;
    const data = await readJson(response);
    if (data === null) throw new RequestError('Le serveur a renvoyé une réponse inattendue.', response.status);
    return data;
  });
}

const projectPath = (id) => `/api/projects/${encodeURIComponent(id)}`;
const recordingPath = (path, id) => `${path}/recordings/${encodeURIComponent(id)}`;
const accountHeaders = (userId) => userId == null ? {} : { 'X-Airchord-User': String(userId) };

export async function readRemoteAudio(projectId, recordingId, ownerId, userId, signal) {
  const path = ownerId == null
    ? projectPath(projectId)
    : `/api/admin/users/${encodeURIComponent(ownerId)}/projects/${encodeURIComponent(projectId)}`;
  try {
    return await fetchData(recordingPath(path, recordingId), { headers: accountHeaders(userId), signal },
      (response) => response.blob(), audioTimeout);
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
}

function copyProject(project) {
  return JSON.parse(JSON.stringify(project));
}

function sameProject(first, second) {
  return JSON.stringify(first) === JSON.stringify(second);
}

function recordingIds(project) {
  const ids = (project?.tracks ?? []).flatMap((track) => [
    track.sampleId,
    ...(track.clips ?? []).map((clip) => clip.recordingId),
  ]);
  return new Set(ids.filter((id) => typeof id === 'string' && id));
}

function openState(storageKey) {
  try {
    const stored = JSON.parse(globalThis.localStorage.getItem(storageKey));
    return {
      cached: new Map(stored?.cached),
      drafts: new Map(stored?.drafts),
      audio: new Map((stored?.audio || []).map(([id, recordings]) => [id, new Map(recordings)])),
    };
  } catch {
    return { cached: new Map(), drafts: new Map(), audio: new Map() };
  }
}

function validPacket(packet, id = packet?.project?.id) {
  return typeof id === 'string' && packet?.project?.id === id && Number.isInteger(packet.revision) && packet.revision > 0;
}

function networkStatus(error) {
  return error?.status === 0 || globalThis.navigator?.onLine === false ? 'offline' : 'error';
}

function pausesOutbox(error) {
  return [0, 401, 403].includes(error?.status);
}

export function createCloudSync({ userId, onStatus = () => {}, onChange = () => {}, readAudio = async () => null }) {
  const storageKey = `airchord.cloud.v1.${encodeURIComponent(userId)}`;
  const { cached, drafts, audio } = openState(storageKey);
  const headers = accountHeaders(userId);
  const lifetime = new AbortController();
  let disposed = false;
  let timer;
  let activeFlush;
  let activeRefresh;
  let retries = 0;

  function persist() {
    try {
      globalThis.localStorage.setItem(storageKey, JSON.stringify({
        cached: [...cached],
        drafts: [...drafts],
        audio: [...audio].map(([id, uploads]) => [id, [...uploads]]),
      }));
      return true;
    } catch {
      return false;
    }
  }

  function listProjects() {
    const projects = new Map([...cached].map(([id, value]) => [id, value.project]));
    for (const [id, draft] of drafts) projects.set(id, draft.project);
    return [...projects.values()].map(copyProject);
  }

  function schedule(delay = syncDelay) {
    clearTimeout(timer);
    if (!disposed) timer = setTimeout(() => { void flush(); }, delay);
  }

  function save(project) {
    if (disposed) return false;
    const draft = drafts.get(project.id);
    const base = cached.get(project.id);
    if (sameProject(project, draft?.project ?? base?.project)) {
      if (!draft || persist()) return true;
      onStatus('error');
      return false;
    }
    drafts.set(project.id, {
      ...draft,
      project: copyProject(project),
      revision: draft?.revision ?? base?.revision ?? 0,
      baseRecordingIds: draft?.baseRecordingIds ?? [...recordingIds(base?.project)],
    });
    retries = 0;
    schedule();
    const saved = persist();
    onStatus(saved ? 'local' : 'error');
    return saved;
  }

  function install(packet) {
    const id = packet.project.id;
    if (packet.revision >= (cached.get(id)?.revision || 0)) cached.set(id, packet);
  }

  function pruneAudio(projectId, ids) {
    const uploads = audio.get(projectId);
    if (!uploads) return;
    for (const recordingId of uploads.keys()) {
      if (!ids.has(recordingId)) uploads.delete(recordingId);
    }
    if (!uploads.size) audio.delete(projectId);
  }

  function acceptDraft(id, draft, packet) {
    install(packet);
    const ids = recordingIds(packet.project);
    pruneAudio(id, ids);
    const uploads = audio.get(id) || new Map();
    const existing = new Set(draft.baseRecordingIds);
    for (const recordingId of ids) {
      if (!existing.has(recordingId)) uploads.set(recordingId, draft.sourceProjectId || id);
    }
    if (uploads.size) audio.set(id, uploads);

    const latest = drafts.get(id);
    if (latest === draft) drafts.delete(id);
    else if (latest) {
      drafts.set(id, { ...latest, revision: packet.revision, baseRecordingIds: [...ids] });
    }
    persist();
  }

  function splitConflict(id, current) {
    const draft = drafts.get(id);
    if (!draft) return;
    const suffix = ' · copie locale';
    const copy = {
      ...draft.project,
      id: globalThis.crypto?.randomUUID?.() ?? `airchord-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      name: `${draft.project.name.slice(0, 1024 - suffix.length)}${suffix}`,
    };
    if (current) install(current);
    else cached.delete(id);
    pruneAudio(id, recordingIds(current?.project));
    drafts.delete(id);
    drafts.set(copy.id, { project: copy, revision: 0, baseRecordingIds: [], sourceProjectId: draft.sourceProjectId || id });
    persist();
    onChange(listProjects());
  }

  async function uploadDraft(id, draft) {
    try {
      const packet = await request(projectPath(id), {
        method: 'PUT', headers, signal: lifetime.signal,
        body: { project: draft.project, revision: draft.revision },
      });
      if (disposed) return;
      if (!validPacket(packet, id)) throw new Error('La révision du projet est invalide.');
      acceptDraft(id, draft, packet);
    } catch (error) {
      if (disposed) return;
      if (error.status !== 409 || !Object.hasOwn(error.data ?? {}, 'current')) throw error;
      const current = error.data.current;
      if (current !== null && !validPacket(current, id)) throw error;
      if (current && sameProject(draft.project, current.project)) acceptDraft(id, draft, current);
      else splitConflict(id, current);
    }
  }

  async function uploadRecording(id, recordingId, sourceId) {
    const path = recordingPath(projectPath(id), recordingId);
    let blob = await readAudio(id, recordingId);
    if (!blob && sourceId !== id) blob = await readAudio(sourceId, recordingId);
    if (disposed) return false;
    if (!blob && sourceId !== id) blob = await readRemoteAudio(sourceId, recordingId, undefined, userId, lifetime.signal);
    if (disposed) return false;
    if (!blob) {
      const uploaded = await readRemoteAudio(id, recordingId, undefined, userId, lifetime.signal);
      if (uploaded) return true;
      throw new Error('Une prise audio attend son fichier original.');
    }
    await fetchData(path, {
      method: 'PUT', headers: { ...headers, 'Content-Type': blob.type.startsWith('audio/') ? blob.type : 'audio/octet-stream' },
      signal: lifetime.signal, body: blob,
    }, () => null, audioTimeout);
    return true;
  }

  async function processOutbox() {
    if (!drafts.size && !audio.size) return;
    if (globalThis.navigator?.onLine === false) {
      onStatus('offline');
      return;
    }
    onStatus('syncing');
    let failure;
    const attempted = new Set();
    for (const [id, draft] of drafts) {
      if (disposed) return;
      if (attempted.has(id)) continue;
      attempted.add(id);
      try {
        await uploadDraft(id, draft);
      } catch (error) {
        if (pausesOutbox(error)) {
          failure = error;
          break;
        }
        failure ??= error;
      }
    }
    if (!pausesOutbox(failure)) {
      for (const [id, uploads] of audio) {
        for (const [recordingId, sourceId] of uploads) {
          if (disposed) return;
          try {
            if (await uploadRecording(id, recordingId, sourceId) && !disposed) {
              uploads.delete(recordingId);
              if (!uploads.size) audio.delete(id);
              persist();
            }
          } catch (error) {
            if (pausesOutbox(error)) {
              failure = error;
              break;
            }
            failure ??= error;
          }
        }
        if (pausesOutbox(failure)) break;
      }
    }
    if (disposed) return;
    if (failure) {
      onStatus(networkStatus(failure));
      if (![401, 403].includes(failure.status)) {
        const delay = retryDelays[Math.min(retries++, retryDelays.length - 1)];
        schedule(delay);
      }
    } else if (drafts.size || audio.size) {
      onStatus('local');
      schedule();
    } else {
      clearTimeout(timer);
      retries = 0;
      onStatus('synced');
    }
  }

  function flush() {
    if (disposed) return Promise.resolve();
    if (!activeFlush) {
      clearTimeout(timer);
      activeFlush = processOutbox().finally(() => { activeFlush = undefined; });
    }
    return activeFlush;
  }

  async function fetchProjects() {
    const previous = new Map(cached);
    try {
      const data = await request('/api/projects', { headers, signal: lifetime.signal });
      if (disposed) return listProjects();
      if (!Array.isArray(data.projects) || !data.projects.every((entry) => validPacket(entry))) {
        throw new Error('La liste des projets est invalide.');
      }
      const returned = new Set(data.projects.map((entry) => entry.project.id));
      for (const [id, entry] of previous) {
        if (!returned.has(id) && cached.get(id) === entry && !drafts.has(id)) cached.delete(id);
      }
      for (const entry of data.projects) install(entry);
      const persisted = persist();
      onChange(listProjects());
      if (drafts.size || audio.size) schedule(0);
      else if (!activeFlush) onStatus(persisted ? 'synced' : 'error');
    } catch (error) {
      if (!disposed && !activeFlush) {
        onStatus(networkStatus(error));
        if ((drafts.size || audio.size) && ![401, 403].includes(error.status)) schedule(retryDelays[0]);
      }
    }
    return listProjects();
  }

  function refresh() {
    if (disposed) return Promise.resolve(listProjects());
    activeRefresh ??= fetchProjects().finally(() => { activeRefresh = undefined; });
    return activeRefresh;
  }

  function reconnect() {
    retries = 0;
    void refresh();
  }

  function dispose() {
    disposed = true;
    lifetime.abort();
    clearTimeout(timer);
    globalThis.removeEventListener?.('online', reconnect);
  }

  globalThis.addEventListener?.('online', reconnect);
  return { get projects() { return listProjects(); }, refresh, save, flush, dispose };
}
