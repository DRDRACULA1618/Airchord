import { isDrumPitch, trackMeta } from '../src/demo.js';
import { HttpError, readBody, readJson, sendJson } from './http.js';

const MAX_PROJECT_BYTES = 4 * 1024 * 1024;
const MAX_AUDIO_BYTES = 32 * 1024 * 1024;
const MAX_BEATS = 16_384;
const ID = /^[a-zA-Z0-9-]{1,80}$/;
const OWN_ROUTE = /^\/api\/projects(?:\/([^/]+)(?:\/recordings\/([^/]+))?)?$/;
const ADMIN_ROUTE = /^\/api\/admin\/users\/([^/]+)\/projects(?:\/([^/]+)\/recordings\/([^/]+))?$/;

function validId(value) {
  return typeof value === 'string' && ID.test(value);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isLabel(value) {
  return typeof value === 'string' && value.length <= 1024;
}

function inRange(value, minimum, maximum) {
  return Number.isFinite(value) && value >= minimum && value <= maximum;
}

function validBend(bend) {
  return isObject(bend) && inRange(bend.time, 0, MAX_BEATS) && (
    inRange(bend.semitones, -127, 127) ||
    (bend.semitones == null && inRange(bend.pitch, 0, 127))
  );
}

function validNote(note) {
  return isObject(note) &&
    Number.isInteger(note.pitch) &&
    inRange(note.pitch, 0, 127) &&
    inRange(note.start, 0, MAX_BEATS) &&
    inRange(note.duration, Number.MIN_VALUE, MAX_BEATS) &&
    (note.velocity == null || inRange(note.velocity, 1, 127)) &&
    (note.bends == null || (Array.isArray(note.bends) && note.bends.every(validBend)));
}

function validExpression(expression) {
  if (!isObject(expression)) return false;
  const { swing, strum } = expression;
  return (swing == null || (isObject(swing) && inRange(swing.amount, 50, 75) &&
    [8, 16, 32].includes(swing.division))) &&
    (strum == null || (isObject(strum) && inRange(strum.delayMs, 0, 100) &&
      ['up', 'down'].includes(strum.direction)));
}

function validTempoMap(changes) {
  return Array.isArray(changes) && changes.length > 0 &&
    changes.every((change, index) => isObject(change) &&
      inRange(change.time, 0, MAX_BEATS * 60) && inRange(change.bpm, 1, 400) &&
      (index === 0 ? change.time === 0 : change.time > changes[index - 1].time));
}

function validClip(clip) {
  return isObject(clip) &&
    validId(clip.id) &&
    isLabel(clip.name) &&
    inRange(clip.start, 0, MAX_BEATS) &&
    inRange(clip.length, Number.MIN_VALUE, MAX_BEATS - clip.start) &&
    (clip.recordingId == null || validId(clip.recordingId)) &&
    (clip.quantize == null || [4, 8, 16, 32].includes(clip.quantize)) &&
    (clip.midiEdited == null || typeof clip.midiEdited === 'boolean') &&
    (clip.expression == null || validExpression(clip.expression)) &&
    (clip.recordedBpm == null || inRange(clip.recordedBpm, 1, 400)) &&
    (clip.tempoMap == null || validTempoMap(clip.tempoMap)) &&
    (clip.audioOffset == null || inRange(clip.audioOffset, -1, 2)) &&
    (clip.audioBaseOffset == null || inRange(clip.audioBaseOffset, 0, 2)) &&
    (clip.notesOffset == null || inRange(clip.notesOffset, -1, 2)) &&
    (clip.correctionMs == null || inRange(clip.correctionMs, -250, 500)) &&
    (clip.waveform == null || (Array.isArray(clip.waveform) &&
      clip.waveform.length <= 4096 && clip.waveform.every((value) => inRange(value, 0, 1)))) &&
    Array.isArray(clip.notes) &&
    clip.notes.length <= 25_000 &&
    clip.notes.every(validNote);
}

function validTrack(track) {
  return isObject(track) &&
    validId(track.id) &&
    typeof track.instrument === 'string' &&
    Object.hasOwn(trackMeta, track.instrument) &&
    isLabel(track.name) &&
    inRange(track.transpose, -127, 127) &&
    (track.sampleId == null || validId(track.sampleId)) &&
    (track.instrument !== 'drum-sample' || isDrumPitch(track.drumPitch)) &&
    (track.glide == null || typeof track.glide === 'boolean') &&
    (track.playMidi == null || typeof track.playMidi === 'boolean') &&
    (track.perfectTune == null || typeof track.perfectTune === 'boolean') &&
    (track.autoGlide == null || typeof track.autoGlide === 'boolean') &&
    (track.quantizeGrid == null || [4, 8, 16, 32].includes(track.quantizeGrid)) &&
    (track.solo == null || typeof track.solo === 'boolean') &&
    (track.muted == null || typeof track.muted === 'boolean') &&
    (track.glideTime == null || inRange(track.glideTime, 0, 1)) &&
    (track.volume == null || inRange(track.volume, 0, 1)) &&
    Array.isArray(track.clips) &&
    track.clips.length <= 2048 &&
    track.clips.every(validClip);
}

function validProject(project, id) {
  return isObject(project) &&
    project.id === id &&
    isLabel(project.name) &&
    inRange(project.bpm, 1, 400) &&
    inRange(project.transpose, -127, 127) &&
    Array.isArray(project.tracks) &&
    project.tracks.length <= 128 &&
    project.tracks.every(validTrack);
}

function projectEnvelope(row) {
  if (!row) return null;
  return {
    project: JSON.parse(row.data),
    revision: row.revision,
    updatedAt: row.updated_at,
  };
}

function requireMethod(req, res, methods) {
  if (methods.includes(req.method)) return;
  res.setHeader('Allow', methods.join(', '));
  throw new HttpError(405, 'Cette méthode n’est pas autorisée.');
}

function audioType(req) {
  const type = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  if (!type || !/^audio\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(type)) {
    throw new HttpError(415, 'Le fichier doit avoir un type audio.');
  }
  return type;
}

export function createProjects(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      owner_id TEXT NOT NULL,
      id TEXT NOT NULL,
      data TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (owner_id, id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS project_recordings (
      owner_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      id TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      audio BLOB NOT NULL,
      PRIMARY KEY (owner_id, project_id, id),
      FOREIGN KEY (owner_id, project_id) REFERENCES projects (owner_id, id) ON DELETE CASCADE
    ) STRICT;
  `);

  const listProjects = db.prepare(`
    SELECT data, revision, updated_at FROM projects
    WHERE owner_id = ? ORDER BY updated_at DESC, id
  `);
  const findProject = db.prepare(`
    SELECT data, revision, updated_at FROM projects WHERE owner_id = ? AND id = ?
  `);
  const projectExists = db.prepare('SELECT 1 FROM projects WHERE owner_id = ? AND id = ?');
  const addProject = db.prepare(`
    INSERT INTO projects (owner_id, id, data, revision, updated_at)
    VALUES (?, ?, ?, 1, ?)
    ON CONFLICT (owner_id, id) DO NOTHING
    RETURNING data, revision, updated_at
  `);
  const updateProject = db.prepare(`
    UPDATE projects SET data = ?, revision = revision + 1, updated_at = ?
    WHERE owner_id = ? AND id = ? AND revision = ?
    RETURNING data, revision, updated_at
  `);
  const findRecording = db.prepare(`
    SELECT mime_type, audio FROM project_recordings
    WHERE owner_id = ? AND project_id = ? AND id = ?
  `);
  const putRecording = db.prepare(`
    INSERT INTO project_recordings (owner_id, project_id, id, mime_type, audio)
    SELECT owner_id, id, ?, ?, ? FROM projects WHERE owner_id = ? AND id = ?
    ON CONFLICT (owner_id, project_id, id) DO UPDATE
      SET mime_type = excluded.mime_type, audio = excluded.audio
  `);

  async function writeProject(req, res, ownerId, projectId) {
    const body = await readJson(req, MAX_PROJECT_BYTES);
    const { project, revision } = body;

    if (!Number.isSafeInteger(revision) || revision < 0 || !validProject(project, projectId)) {
      throw new HttpError(400, 'Les données du projet ou sa révision sont invalides.');
    }

    let data;
    try {
      data = JSON.stringify(project);
    } catch {
      throw new HttpError(400, 'Les données du projet sont trop imbriquées.');
    }
    const updatedAt = new Date().toISOString();
    const result = revision === 0
      ? addProject.get(ownerId, projectId, data, updatedAt)
      : updateProject.get(data, updatedAt, ownerId, projectId, revision);

    if (!result) {
      sendJson(res, 409, {
        error: 'Ce projet a été modifié depuis son ouverture.',
        current: projectEnvelope(findProject.get(ownerId, projectId)),
      });
      return;
    }

    sendJson(res, 200, projectEnvelope(result));
  }

  async function writeRecording(req, res, ownerId, projectId, recordingId) {
    if (!projectExists.get(ownerId, projectId)) {
      throw new HttpError(404, 'Projet introuvable.');
    }

    const type = audioType(req);
    const audio = await readBody(req, MAX_AUDIO_BYTES);
    if (!audio.length) throw new HttpError(400, 'Le fichier audio est vide.');

    const result = putRecording.run(recordingId, type, audio, ownerId, projectId);
    if (!result.changes) throw new HttpError(404, 'Projet introuvable.');

    sendJson(res, 200, { recordingId });
  }

  function readRecording(res, ownerId, projectId, recordingId) {
    const recording = findRecording.get(ownerId, projectId, recordingId);
    if (!recording) throw new HttpError(404, 'Enregistrement introuvable.');

    res.writeHead(200, {
      'Content-Type': recording.mime_type,
      'Content-Length': recording.audio.byteLength,
      'Content-Disposition': 'attachment',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(recording.audio);
  }

  async function handle(req, res, url, user) {
    const ownRoute = OWN_ROUTE.exec(url.pathname);
    const adminRoute = ADMIN_ROUTE.exec(url.pathname);
    if (!ownRoute && !adminRoute) return false;
    if (!user) throw new HttpError(401, 'Connectez-vous pour accéder aux projets.');
    const expectedUser = req.headers['x-airchord-user'];
    if (ownRoute && expectedUser !== undefined && expectedUser !== user.id) {
      throw new HttpError(403, 'Le compte actif a changé.', 'ACCOUNT_CHANGED');
    }
    if (adminRoute && user.role !== 'admin') {
      throw new HttpError(403, 'Cet accès est réservé aux administrateurs.');
    }

    const [projectId, recordingId] = ownRoute ? ownRoute.slice(1) : adminRoute.slice(2);
    const ownerId = adminRoute?.[1] ?? user.id;
    if (!validId(ownerId) || (projectId !== undefined && !validId(projectId)) ||
      (recordingId !== undefined && !validId(recordingId))) {
      throw new HttpError(400, 'Identifiant de projet, de membre ou d’enregistrement invalide.');
    }

    if (recordingId) {
      requireMethod(req, res, adminRoute ? ['GET'] : ['GET', 'PUT']);
      if (req.method === 'GET') readRecording(res, ownerId, projectId, recordingId);
      else await writeRecording(req, res, ownerId, projectId, recordingId);
    } else if (projectId) {
      requireMethod(req, res, ['PUT']);
      await writeProject(req, res, ownerId, projectId);
    } else {
      requireMethod(req, res, ['GET']);
      sendJson(res, 200, { projects: listProjects.all(ownerId).map(projectEnvelope) });
    }

    return true;
  }

  return { handle };
}
