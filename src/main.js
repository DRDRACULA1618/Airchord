import './style.css';
import { icon } from './icons.js';
import { animateBrandIntro } from './brand-intro.js';
import { arrangeClip, QUANTIZE_DIVISIONS } from './arrangement.js';
import { beatsAtTime, makeTempoTimeline, rebaseRecordingNote, recordingSections } from './tempo-map.js';
import { makeDemoProject, makeProject, makeTrack, trackMeta } from './demo.js';
import { createInstrumentEngine, renderInstrumentMix } from './instruments.js';
import { initExportDialog } from './export-dialog.js';
import { initPianoRoll } from './piano-roll.js';
import { readDrumKit } from './drum-kit.js';
import { initDrumSequencer } from './drum-sequencer.js';
import { encodeMp3, exportStem, makeZip, shareZip } from './export-files.js';
import { createMidiFile, transcribeRhythm, transcribeVoice } from './transcription.js';
import { createVoiceCapture, decodeAudio } from './capture.js';
import { loadSession, saveSession, saveRecording, loadRecording } from './session.js';
import { initAccounts } from './accounts.js';
import { createCloudSync, readRemoteAudio, request } from './cloud.js';
import { appendDraftChunk, deleteDraft, getDrafts, startDraft, tryLockDraft, updateDraftTempo } from './drafts.js';

const $ = (id) => document.getElementById(id);
const newId = () => globalThis.crypto?.randomUUID?.() ?? `airchord-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);
const drumPitches = { clap: 39, snare: 38, kick: 36 };
const percussionPitch = (track) => track.drumPitch ?? drumPitches[track.instrument];
const previews = { pad: 59, 'soft-lead': 71, 'hard-lead': 66, 'ride-bass': 47, '808': 35 };

const demo = makeDemoProject();
let session = loadSession({ activeId: demo.id, projects: [demo] });
if (!Array.isArray(session?.projects) || !session.projects.length) {
  session = { activeId: demo.id, projects: [demo] };
}
let localSession = session;
let account;
let cloud;
let adminView;
let pendingCloudProjects;
let editingClip;
let drumPattern;
let accountChange = 0;
const projectHistories = new Map();
let historyGroup;
let project = session.projects.find(({ id }) => id === session.activeId) ?? session.projects[0];
let selectedId = project.tracks[0]?.id;
let selectedClipId;
let selectedClipIds = new Set();
let timelineMoveEnabled = true;
let cursor = 0;
let playback;
let retimeTimer;
let draftTempoTimer;
let startingPlayback = false;
let clickMode;
// The current transport defaults to a four-beat loop with an audible count.
const savedCountIn = loadPreference('count-in');
let countInBeats = [0, 4, 8].includes(savedCountIn) ? savedCountIn : 4;
const savedTransport = loadPreference('transport.v2');
let recordingCorrectionMs = clamp(Number(loadPreference('recording-correction-ms')) || 0, -250, 500);
let metronomeEnabled = savedTransport?.metronome !== false;
let loopEnabled = savedTransport?.loop !== false;
let playbackRequest = 0;
let recording;
let countIn;
let busy = false;
let frame;
let noticeTimer;
const engine = createInstrumentEngine();
let capture;
const liveRecordings = new Map();
const decodedKit = new Map();
const decodedVoice = new Map();
const voiceSources = new Set();

document.querySelectorAll('[data-icon]').forEach((el) => { el.innerHTML = icon(el.dataset.icon); });

function loadPreference(key) {
  try { return JSON.parse(localStorage.getItem(`airchord.${key}`)); } catch { return null; }
}

function savePreference(key, value) {
  try {
    if (value == null) localStorage.removeItem(`airchord.${key}`);
    else localStorage.setItem(`airchord.${key}`, JSON.stringify(value));
  } catch { /* The editor can still run without view preferences. */ }
}

const scope = () => account?.id ?? 'local';
const audioKey = (id, owner = account?.id) => owner ? `${owner}:${id}` : id;
const viewKey = () => `view.${scope()}.${project.id}`;

function rememberView() {
  if (!adminView) savePreference(viewKey(), { cursor, selectedId, selectedClipId });
}

function restoreView() {
  const view = loadPreference(viewKey());
  cursor = Math.max(0, Math.min(40000, Number(view?.cursor) || 0));
  const track = project.tracks.find(({ id }) => id === view?.selectedId) ?? project.tracks[0];
  selectedId = track?.id;
  selectedClipId = track?.clips.find(({ id }) => id === view?.selectedClipId)?.id;
  selectedClipIds = new Set(selectedClipId ? [selectedClipId] : []);
}

function setSaveStatus(status) {
  const labels = {
    local: 'Sauvegarde automatique',
    syncing: 'Synchronisation…',
    synced: 'Synchronisé sur votre compte',
    offline: 'Sauvegardé sur cet appareil',
    error: 'Synchronisation à reprendre',
    unavailable: 'Sauvegarde indisponible',
  };
  const dot = document.createElement('i');
  if (status === 'unavailable' || status === 'error') dot.className = 'unsaved';
  $('save-status').replaceChildren(dot, document.createTextNode(labels[status] ?? labels.local));
}

function historyFor(idea) {
  const key = `${scope()}:${idea.id}`;
  if (!projectHistories.has(key)) {
    projectHistories.set(key, { past: [], future: [], snapshot: JSON.stringify(idea) });
  }
  return projectHistories.get(key);
}

function updateHistoryControls() {
  const history = historyFor(project);
  const locked = Boolean(recording || countIn || busy || adminView);
  $('undo-project').disabled = locked || !history.past.length;
  $('redo-project').disabled = locked || !history.future.length;
}

function recordProjectHistory(idea, mode = 'edit') {
  const history = historyFor(idea);
  const next = JSON.stringify(idea);
  if (history.snapshot === next) return;
  if (mode === 'undo' && history.past.at(-1) === next) {
    history.future.push(history.snapshot);
    history.past.pop();
  } else if (mode === 'redo' && history.future.at(-1) === next) {
    history.past.push(history.snapshot);
    history.future.pop();
  } else if (mode !== 'restore') {
    if (!historyGroup || historyGroup.id !== idea.id || !historyGroup.captured) {
      history.past.push(history.snapshot);
      if (history.past.length > 100) history.past.shift();
      if (historyGroup?.id === idea.id) historyGroup.captured = true;
    }
    history.future = [];
  }
  history.snapshot = next;
}

function restoreProjectHistory(direction) {
  if (busy || recording || countIn || adminView) return;
  const history = historyFor(project);
  const from = direction === 'undo' ? history.past : history.future;
  const to = direction === 'undo' ? history.future : history.past;
  const snapshot = from.pop();
  if (!snapshot) return;
  to.push(history.snapshot);
  history.snapshot = snapshot;
  historyGroup = undefined;
  stopPlayback();
  const restored = JSON.parse(snapshot);
  const index = session.projects.findIndex(({ id }) => id === restored.id);
  if (index < 0) return;
  session.projects[index] = restored;
  project = restored;
  const track = project.tracks.find(({ id }) => id === selectedId) ?? project.tracks[0];
  selectedId = track?.id;
  if (!track?.clips.some(({ id }) => id === selectedClipId)) selectedClipId = undefined;
  persist(project, { historyMode: 'restore' });
  render();
}

function persist(changed = project, { historyMode = 'edit' } = {}) {
  if (adminView) return false;
  try {
    if (changed) recordProjectHistory(changed, historyMode);
    if (account) {
      savePreference(`active.${scope()}`, session.activeId);
      if (changed && cloud?.save(changed) === false) {
        throw new Error('Sauvegarde locale indisponible.');
      }
    } else {
      saveSession(localSession);
      setSaveStatus('local');
    }
    rememberView();
    updateHistoryControls();
    return true;
  } catch {
    setSaveStatus('unavailable');
    notify('La sauvegarde est indisponible. Exportez votre MIDI pour conserver votre travail.', 10000);
    return false;
  }
}

function notify(message, duration = 4600) {
  clearTimeout(noticeTimer);
  $('notice').textContent = message;
  $('notice').hidden = false;
  noticeTimer = setTimeout(() => { $('notice').hidden = true; }, duration);
}

const selectedTrack = () => project.tracks.find(({ id }) => id === selectedId);
const secondsPerBeat = () => 60 / project.bpm;
const endBeat = (tracks = project.tracks) => Math.max(0, ...tracks.flatMap(({ clips }) => clips.map((clip) => clip.start + clip.length)));
const activeTracks = (tracks = project.tracks) => {
  const solo = tracks.some((track) => track.solo && !track.muted);
  return tracks.filter((track) => !track.muted && (!solo || track.solo));
};
const formatTime = (seconds) => {
  const whole = Math.floor(Math.max(0, seconds));
  return [Math.floor(whole / 60), whole % 60].map((value) => String(value).padStart(2, '0')).join(':');
};
const styles = (meta) => `--track-color:${meta.color};--track-tint:${meta.tint};--track-ink:${meta.ink}`;
const trackType = (track) => {
  if (track.instrument === 'voice') return 'Voix';
  if (track.sampleId) return 'One-shot importé';
  return trackMeta[track.instrument].drum ? 'Percussion' : 'Instrument virtuel';
};

function clipVisual(clip, track) {
  const notes = arrangeClip(clip, track, { bpm: project.bpm });
  if (clip.waveform?.length && !clip.midiEdited && (!notes.length || !(clip.quantize || clip.expression || track.autoGlide || track.perfectTune))) {
    return `<span class="clip-wave">${clip.waveform.map((value) => `<i style="height:${4 + value * 22}px"></i>`).join('')}</span>`;
  }
  const pitches = notes.map((note) => note.pitch);
  const low = Math.min(...pitches);
  const spread = Math.max(8, Math.max(...pitches) - low);
  return `<span class="clip-notes">${notes.slice(0, 160).map((note) => {
    const top = trackMeta[track.instrument].drum ? 53 : 78 - ((note.pitch - low) / spread) * 64;
    return `<i style="left:${note.start / clip.length * 100}%;width:${note.duration / clip.length * 100}%;top:${top}%"></i>`;
  }).join('')}</span>`;
}

function renderTimeline() {
  const allClips = project.tracks.flatMap((track) => track.clips);
  const available = new Set(allClips.map(({ id }) => id));
  selectedClipIds = new Set([...selectedClipIds].filter((id) => available.has(id)));
  if (!selectedClipId) selectedClipIds.clear();
  else if (!selectedClipIds.has(selectedClipId)) selectedClipIds = new Set(available.has(selectedClipId) ? [selectedClipId] : []);
  const bars = Math.max(8, Math.ceil((endBeat() + 1) / 4), Math.floor(cursor / 4) + 1);
  $('timeline').classList.toggle('is-move-mode', timelineMoveEnabled && !adminView);
  $('timeline').style.setProperty('--bars', bars);
  $('timeline').dataset.beats = bars * 4;
  const rows = project.tracks.map((track, index) => {
    const meta = trackMeta[track.instrument];
    const active = track.id === selectedId;
    const rec = recording?.track.id === track.id || countIn?.track.id === track.id;
    const label = escapeHtml(track.name);
    const classes = `${active ? ' is-selected' : ''}${track.muted ? ' is-muted' : ''}`;
    return `<div class="track-label${classes}" style="${styles(meta)}" data-track-label="${track.id}">
      <button type="button" class="track-select" data-select="${track.id}" aria-label="Sélectionner ${label}" aria-pressed="${active}">
        <span class="track-number">${String(index + 1).padStart(2, '0')}</span><span class="instrument-icon">${icon(meta.icon)}</span>
        <span class="track-name"><strong>${label}</strong><small>${trackType(track)}${track.solo ? ' · Solo' : ''}</small></span>
      </button>
      <button type="button" class="track-rec${rec ? ' is-recording' : ''}" aria-pressed="${rec}" aria-label="${rec ? 'Arrêter' : 'Enregistrer sur'} ${label}" title="${rec ? 'Arrêter' : 'Enregistrer sur'} ${label}" data-record="${track.id}" ${adminView ? 'disabled' : ''}><span></span>REC</button>
      <button type="button" class="icon-button track-mute" data-mute="${track.id}" ${adminView ? 'disabled' : ''} aria-pressed="${track.muted}" aria-label="Couper le son de ${label}" title="Couper le son">${icon(track.muted ? 'mute' : 'volume')}</button>
    </div>
    <div class="lane grid-lines${classes}" data-lane="${track.id}" style="${styles(meta)}">
      ${track.clips.map((clip) => `<button type="button" data-clip="${clip.id}" data-track="${track.id}" aria-pressed="${selectedClipIds.has(clip.id)}" class="clip${selectedClipIds.has(clip.id) ? ' is-clip-selected' : ''}" style="--clip-left:${clip.start / (bars * 4) * 100}%;--clip-width:${clip.length / (bars * 4) * 100}%" title="${escapeHtml(clip.name)} · ${clip.notes.length} notes MIDI"><span class="clip-title">${escapeHtml(clip.name)}</span>${clipVisual(clip, track)}</button>`).join('')}
    </div>`;
  }).join('');
  $('timeline').innerHTML = `<div class="track-label track-heading"><span>Pistes <small>${project.tracks.length}</small></span>
      <button type="button" class="icon-button add-button" id="add-track" ${adminView ? 'disabled' : ''} title="Ajouter une piste" aria-label="Ajouter une piste">${icon('plus')}</button>
    </div>
    <div class="ruler grid-lines" id="ruler" aria-label="Mesures">${Array.from({ length: bars }, (_, index) => `<button type="button" data-bar="${index}" aria-label="Aller à la mesure ${index + 1}">${index + 1}</button>`).join('')}</div>
    ${rows || `<div class="track-label empty-label"></div><div class="lane grid-lines empty-lane">${adminView ? '' : `<button type="button" class="button" data-add>${icon('plus')} Ajouter votre première piste</button>`}</div>`}
    <div class="playhead-area" aria-hidden="true"><div id="playhead" class="playhead"></div></div>`;
  updateTimelineEditControls(allClips.length);
  updatePosition();
}

function updateTimelineEditControls(clipCount = project.tracks.reduce((total, track) => total + track.clips.length, 0)) {
  $('timeline-move').setAttribute('aria-pressed', String(timelineMoveEnabled));
  $('timeline-move').disabled = Boolean(adminView || busy || recording);
  $('timeline-select-all').disabled = !clipCount || Boolean(adminView || busy || recording);
  $('timeline-selection-count').textContent = selectedClipIds.size > 1 ? `${selectedClipIds.size} clips` : '';
}

function renderInspector() {
  const track = selectedTrack();
  $('tune-track').textContent = track?.name ?? 'Piste';
  $('perfect-tune').setAttribute('aria-pressed', String(Boolean(track?.perfectTune)));
  $('perfect-tune').disabled = !track || Boolean(trackMeta[track.instrument].drum) || Boolean(adminView || busy || recording);
  if (!track) {
    $('inspector').innerHTML = `<span class="inspector-empty">${icon('mic')} ${adminView ? 'Ce projet ne contient aucune piste.' : 'Ajoutez une piste pour enregistrer votre première idée.'}</span>`;
    return;
  }
  const meta = trackMeta[track.instrument];
  const clip = track.clips.find(({ id }) => id === selectedClipId);
  const clips = clip ? [clip] : track.clips;
  const hasNotes = clips.some((item) => item.notes.length);
  const quantized = clips.some((item) => item.quantize);
  const grid = track.quantizeGrid ?? clip?.quantize ?? 16;
  const disabled = adminView ? 'disabled' : '';
  $('inspector').innerHTML = `<div class="inspector-track" style="${styles(meta)}">
      <span class="instrument-icon">${icon(meta.icon)}</span><div><strong>${escapeHtml(track.name)}</strong><small>${clip ? `${escapeHtml(clip.name)} · ${clip.notes.length} note${clip.notes.length === 1 ? '' : 's'} MIDI` : 'Piste sélectionnée'}</small></div>
    </div>
    <div class="inspector-controls">
      ${meta.drum ? '' : `<div class="glide-buttons" aria-label="Glissé des notes">
        <button type="button" class="button small-button" id="glide" aria-pressed="${track.glide}" title="Glisser de hauteur entre les notes proches" ${disabled}>Glide</button>
        <button type="button" class="button small-button" id="auto-glide" aria-pressed="${Boolean(track.autoGlide)}" title="Chevaucher les notes voisines pour jouer les phrases en legato" ${disabled}>Auto Glide</button>
      </div>`}
      ${(track.glide || track.autoGlide) && !meta.drum ? `<label class="glide-time" title="Durée du glide"><input id="glide-time" ${disabled} aria-label="Durée du glide" type="range" min="0.02" max="0.5" step="0.01" value="${track.glideTime}"><output for="glide-time">${Math.round(track.glideTime * 1000)} ms</output></label>` : ''}
      <div class="quantize-controls">
        <label class="sr-only" for="quantize-grid">Grille de quantisation</label>
        <select id="quantize-grid" ${disabled}>${QUANTIZE_DIVISIONS.map((division) => `<option value="${division}" ${division === grid ? 'selected' : ''}>1/${division}</option>`).join('')}</select>
        <button type="button" class="button small-button quantize-button" data-quantize title="${clip ? 'Quantifier le clip sélectionné' : 'Quantifier les clips de la piste'}" ${hasNotes && !adminView ? '' : 'disabled'}>Quantifier</button>
        ${quantized ? `<button type="button" class="icon-button quantize-reset" data-clear-quantize title="Retirer la quantisation" aria-label="Retirer la quantisation" ${disabled}>${icon('x')}</button>` : ''}
      </div>
      ${track.instrument === 'voice' && track.clips.some((item) => item.notes.length) ? `<button type="button" class="button small-button" data-voice-midi ${disabled} aria-pressed="${Boolean(track.playMidi)}" title="Lire les notes transcrites sur cette piste">Lire en MIDI</button>` : ''}
      <button type="button" class="button small-button" data-solo ${disabled} aria-pressed="${track.solo}">Solo</button>
      <button type="button" class="button small-button" data-preview>${icon('play')} <span>${clip?.notes.length ? 'Écouter MIDI' : 'Écouter'}</span></button>
    </div>
    <div class="inspector-actions">
      ${meta.drum ? `<button type="button" class="button small-button edit-notes-button" data-edit-drums>${icon('drum')} <span>Boîte à rythmes</span></button>` :
      clip ? `<button type="button" class="button small-button edit-notes-button" data-edit-notes>${icon('piano')} <span>${adminView ? 'Voir les notes' : 'Éditer les notes'}</span></button>` :
      adminView ? '' : `<button type="button" class="button small-button edit-notes-button" data-new-midi>${icon('plus')} <span>Clip MIDI</span></button>`}
      ${clip?.recordingId && !meta.drum && !adminView ? `<button type="button" class="button small-button" data-clean-voice>Nettoyer la prise</button>` : ''}
      ${clip?.recordingId ? `<button type="button" class="icon-button" data-preview-original aria-label="Écouter la prise originale" title="Écouter la prise originale">${icon('mic')}</button>
      <button type="button" class="icon-button" data-download-audio aria-label="Télécharger la prise originale" title="Télécharger la prise originale">${icon('download')}</button>` : ''}
      ${clip && !adminView ? `<button type="button" class="icon-button" data-delete-clip aria-label="Supprimer le clip" title="Supprimer le clip">${icon('trash')}</button>` : ''}
      ${adminView ? '' : `<button type="button" class="button import-button" data-import>${icon('upload')} <span>Importer un audio</span></button>`}
    </div>`;
}

function render() {
  updateHistoryControls();
  $('project-name').textContent = project.name;
  updateTransportModes();
  $('bpm').value = project.bpm;
  $('transpose').value = project.transpose;
  $('record').classList.toggle('is-recording', Boolean(recording && !busy) || Boolean(countIn));
  $('record').innerHTML = countIn ? `${icon('square')}<span>Annuler</span>` : recording && !busy ? `${icon('square')}<span>Terminer la prise</span>` : `${icon('mic')}<span>${busy ? 'Traitement…' : 'Enregistrer'}</span>`;
  $('record').disabled = (busy && !countIn) || Boolean(adminView);
  $('count-in').value = String(countInBeats);
  $('count-in').disabled = Boolean(countIn || recording || busy || adminView);
  $('timing-settings').disabled = Boolean(countIn || recording || busy || adminView);
  $('open-projects').disabled = Boolean(adminView);
  $('upload-drum-kit').disabled = Boolean(adminView || busy || recording);
  for (const control of document.querySelectorAll('.transport-settings :is(input,button)')) {
    control.disabled = Boolean(adminView);
  }
  $('admin-view').hidden = !adminView;
  $('admin-view-label').textContent = adminView ? `Projet de ${adminView.owner.name} · Lecture seule` : '';
  $('storage-label').textContent = account ? 'Sauvegarde automatique de vos projets sur cet appareil et sur votre compte.' : 'Vos prises restent sur cet appareil.';
  $('record').setAttribute('aria-label', countIn ? 'Annuler le décompte' : busy ? 'Traitement de la prise' : recording ? 'Terminer la prise' : 'Enregistrer sur la piste sélectionnée');
  $('record-strip').hidden = !(countIn || (recording && !busy));
  renderTimeline();
  renderInspector();
}

function updatePosition() {
  const playhead = $('playhead');
  if (!playhead) return;
  const beats = Number($('timeline').dataset.beats);
  playhead.style.left = `${clamp(cursor / beats * 100, 0, 100)}%`;
  $('beat-counter').textContent = `${Math.floor(cursor / 4) + 1}.${Math.floor(cursor % 4) + 1}.${Math.floor((cursor % 1) * 4) + 1}`;
  $('time-counter').textContent = formatTime(cursor * secondsPerBeat());
}

function updateTransportModes() {
  $('metronome').setAttribute('aria-pressed', String(metronomeEnabled));
  $('loop').setAttribute('aria-pressed', String(loopEnabled));
}

function saveTransportModes() {
  savePreference('transport.v2', { metronome: metronomeEnabled, loop: loopEnabled });
  updateTransportModes();
}

function transportButton() {
  const active = Boolean(playback || startingPlayback);
  $('play').replaceChildren();
  $('play').insertAdjacentHTML('afterbegin', icon(active ? 'pause' : 'play'));
  $('play').setAttribute('aria-label', startingPlayback ? 'Annuler la lecture' : active ? 'Mettre en pause' : 'Lire');
}

function stopClick() {
  clickMode = undefined;
  engine.stopMetronome();
}

function startClick(mode, timing = {}) {
  clickMode = mode;
  void engine.startMetronome({ bpm: project.bpm, ...timing }).catch((error) => {
    if (clickMode !== mode) return;
    clickMode = undefined;
    notify(error.message || 'Le métronome est indisponible.', 7500);
  });
}

function syncClick() {
  if (!metronomeEnabled) {
    stopClick();
    return;
  }
  if (recording && !busy) {
    const context = engine.getContext();
    const startTime = Math.max(context.currentTime + 0.02, recording.audioStart);
    const elapsed = Math.max(0, startTime - recording.audioStart);
    const position = recording.start + beatsAtTime(makeTempoTimeline(recording.tempoMap, recording.tempoMap[0].bpm), elapsed);
    startClick('recording', { startTime, offset: position * secondsPerBeat() });
  } else if (playback) {
    const { startTime, offset, duration, loopLength } = playback;
    startClick('playback', { startTime, offset, duration: loopLength ? undefined : duration, loopLength });
  } else if (!startingPlayback && !busy) {
    startClick('standalone', { offset: cursor * secondsPerBeat() });
  }
}

function stopVoiceSources() {
  for (const { source, gain } of voiceSources) {
    try {
      const now = source.context.currentTime;
      gain.gain.cancelScheduledValues(now);
      gain.gain.setTargetAtTime(0, now, 0.006);
      source.stop(now + 0.02);
    } catch { /* Already stopped. */ }
  }
  voiceSources.clear();
}

function stopPlayback(reset = false) {
  playbackRequest += 1;
  clearTimeout(retimeTimer);
  retimeTimer = undefined;
  startingPlayback = false;
  playback = undefined;
  clickMode = undefined;
  engine.stop();
  stopVoiceSources();
  if (reset) cursor = 0;
  transportButton();
  updatePosition();
}

function noteTracks(tracks, source = project) {
  const beat = 60 / source.bpm;
  return tracks.map((track) => {
    const shift = trackMeta[track.instrument].drum ? 0 : source.transpose + track.transpose;
    return {
      ...track,
      instrument: track.instrument === 'voice' ? 'soft-lead' : track.instrument,
      name: track.name,
      notes: track.clips.flatMap((clip) => arrangeClip({
        ...clip, notes: clip.notes.map((note, index) => ({ ...note, sourceId: `${clip.id}:${index}` })),
      }, track, { bpm: source.bpm }).map((note) => ({
        ...note,
        pitch: clamp(note.pitch + shift, 0, 127),
        start: (clip.start + note.start) * beat,
        duration: note.duration * beat,
        legato: note.legato === true,
        bends: note.bends?.map((bend) => ({ ...bend, time: bend.time * beat })) ?? [],
      }))),
    };
  });
}

async function getRecording(clip, projectId = project.id) {
  const ownerId = adminView?.owner.id;
  const userId = account?.id;
  const key = audioKey(clip.recordingId, ownerId ?? userId);
  if (!ownerId) {
    const local = liveRecordings.get(key) ?? await loadRecording(key).catch(() => null);
    if (local) return local;
  }
  if (!userId) return null;
  const blob = await readRemoteAudio(projectId, clip.recordingId, ownerId, userId);
  if (blob && !ownerId) saveRecording(key, blob).catch(() => {});
  return blob;
}

async function getKitBuffer(track, context, projectId = project.id) {
  if (!track.sampleId) return null;
  const key = audioKey(track.sampleId, adminView?.owner.id ?? account?.id);
  if (decodedKit.has(key)) return decodedKit.get(key);
  try {
    const blob = await getRecording({ recordingId: track.sampleId }, projectId);
    if (!blob) return null;
    const buffer = await decodeAudio(blob, context);
    if (decodedKit.size >= 32) decodedKit.delete(decodedKit.keys().next().value);
    decodedKit.set(key, buffer);
    return buffer;
  } catch {
    return null;
  }
}

async function withKitBuffers(tracks, context, projectId = project.id) {
  return Promise.all(tracks.map(async (track) => track.sampleId && track.notes.length ? {
    ...track, sampleBuffer: await getKitBuffer(track, context, projectId),
  } : track));
}

async function previewDrum(track, velocity = 100) {
  const context = await engine.resume();
  const buffer = await getKitBuffer(track, context);
  if (buffer) await engine.previewSample(buffer, { velocity, volume: track.volume });
  else await engine.preview(track.instrument, percussionPitch(track), { velocity, trackId: track.id });
}

async function getVoiceAudio(clip, context, projectId = project.id) {
  const key = `${audioKey(clip.recordingId, adminView?.owner.id ?? account?.id)}:${projectId}`;
  if (decodedVoice.has(key)) return decodedVoice.get(key);
  const blob = await getRecording(clip, projectId);
  if (!blob) return undefined;
  const buffer = await decodeAudio(blob, context);
  if (decodedVoice.size >= 4) decodedVoice.delete(decodedVoice.keys().next().value);
  decodedVoice.set(key, buffer);
  return buffer;
}

function usesOriginalAudio(track, clip) {
  return clip.recordingId && !clip.midiEdited && (!clip.notes.length ||
    (track.instrument === 'voice' && !track.playMidi && !clip.quantize && !clip.expression && !track.glide && !track.autoGlide && !track.perfectTune));
}

async function loadOriginalAudio(tracks, context, { projectId = project.id, fromBeat = 0, toBeat = Infinity, midiClipId } = {}) {
  const sources = tracks.flatMap((track) => track.clips
    .filter((clip) => clip.id !== midiClipId && usesOriginalAudio(track, clip) &&
      clip.start + clip.length > fromBeat && clip.start < toBeat)
    .map((clip) => ({ track, clip })));
  const decoded = await Promise.all(sources.map(async ({ track, clip }) => {
    try {
      return { track, clip, buffer: await getVoiceAudio(clip, context, projectId) };
    } catch {
      return { track, clip };
    }
  }));
  return decoded.filter(({ buffer }) => buffer);
}

function synthesizedTracks(tracks, originals, source = project) {
  const voiceIds = new Set(originals.map(({ clip }) => clip.id));
  return noteTracks(tracks.map((track) => ({
    ...track, clips: track.clips.filter((clip) => !voiceIds.has(clip.id)),
  })), source);
}

function startVoice(context, buffer, when, { offset = 0, rate = 1, duration, volume = 1 } = {}) {
  const left = buffer.duration - offset;
  const seconds = Number.isFinite(duration) ? Math.min(left, duration * rate) : left;
  if (seconds <= 0 || volume <= 0) return;
  const source = context.createBufferSource();
  const gain = context.createGain();
  source.buffer = buffer;
  source.playbackRate.value = rate;
  gain.gain.value = clamp(volume, 0, 1);
  source.connect(gain).connect(context.destination);
  const voice = { source, gain };
  source.addEventListener('ended', () => {
    voiceSources.delete(voice);
    source.disconnect();
    gain.disconnect();
  });
  voiceSources.add(voice);
  source.start(when, offset, seconds);
}

function playOriginalCycle(context, originals, { startTime, offset, duration }, bpm) {
  const end = offset + duration;
  for (const { clip, track, buffer } of originals) {
    for (const section of recordingSections(clip, buffer, bpm)) {
      const position = Math.max(section.start, offset + Math.max(0, context.currentTime - startTime));
      const sectionEnd = section.start + section.sourceDuration / section.rate;
      const stop = Math.min(end, sectionEnd);
      if (position >= stop) continue;
      startVoice(context, buffer, startTime + position - offset, {
        offset: section.sourceOffset + (position - section.start) * section.rate,
        rate: section.rate, duration: stop - position, volume: track.volume,
      });
    }
  }
}

async function playTracksInRange(tracks, {
  fromBeat, toBeat, loop = false, midiClipId, allowSilent = false, preparedOriginals, resolvePosition, retime = false,
}) {
  const request = playbackRequest;
  const bpm = project.bpm;
  const beat = 60 / bpm;
  const context = await engine.resume();
  if (request !== playbackRequest) return null;
  const firstBeat = loop ? 0 : fromBeat;
  const originals = preparedOriginals ?? await loadOriginalAudio(tracks, context, { fromBeat: firstBeat, toBeat, midiClipId });
  if (request !== playbackRequest) return null;
  const synth = await withKitBuffers(synthesizedTracks(tracks, originals), context);
  if (request !== playbackRequest) return null;
  const hasNotes = synth.some((track) => !track.muted && track.volume !== 0 && track.notes.some((note) =>
    note.start < toBeat * beat && note.start + Math.max(note.duration, track.sampleBuffer?.duration || 0) > firstBeat * beat));
  const hasVoice = originals.some(({ track, clip }) =>
    track.volume !== 0 && clip.start + clip.length > firstBeat);
  const hasAudio = hasNotes || hasVoice;
  if (!hasAudio && !allowSilent) {
    throw new Error('Aucun son jouable à cet endroit. Vérifiez les pistes actives ou ouvrez le clip pour écouter ses notes MIDI.');
  }
  const position = resolvePosition ? clamp(resolvePosition(), 0, Math.max(0, toBeat - 0.00001)) : fromBeat;
  if (retime) stopVoiceSources();
  const timing = await engine.play(synth, {
    offset: position * beat,
    duration: (toBeat - position) * beat,
    loop, preserveVoices: retime,
    onCycle(cycle) {
      if (request === playbackRequest) playOriginalCycle(context, originals, cycle, bpm);
    },
  });
  return request === playbackRequest && timing
    ? { context, hasAudio, bpm, toBeat, loop, tracks, originals, midiClipId, ...timing } : null;
}

async function togglePlayback() {
  if (recording || busy) return;
  if (playback || startingPlayback) {
    stopPlayback();
    rememberView();
    return;
  }

  const tracks = activeTracks();
  const contentEnd = endBeat();
  if (!contentEnd && !metronomeEnabled && !loopEnabled) {
    notify('Enregistrez ou importez une prise pour lancer la lecture.');
    return;
  }
  const toBeat = Math.max(4, loopEnabled ? Math.ceil(contentEnd / 4) * 4 : contentEnd);
  if (cursor >= toBeat) cursor = 0;
  stopPlayback();
  const request = playbackRequest;
  startingPlayback = true;
  transportButton();
  try {
    const timing = await playTracksInRange(tracks, {
      fromBeat: cursor, toBeat, loop: loopEnabled, allowSilent: metronomeEnabled || (!contentEnd && loopEnabled),
    });
    if (request !== playbackRequest) return;
    startingPlayback = false;
    playback = timing ?? undefined;
    transportButton();
    if (!playback) return;
    if (metronomeEnabled) syncClick();
    if (!timing.hasAudio && contentEnd && metronomeEnabled) notify('Seul le métronome joue ici. Vérifiez les pistes actives ou écoutez le clip en Solo.');
    animate();
  } catch (error) {
    if (request !== playbackRequest) return;
    stopPlayback();
    notify(error.message || 'La lecture a échoué.');
  }
}

function playbackPosition(timing, at = timing.context.currentTime) {
  const elapsed = Math.max(0, at - timing.startTime);
  const position = timing.offset + (timing.loopLength ? elapsed : Math.min(elapsed, timing.duration));
  return (timing.loopLength ? position % timing.loopLength : position) * timing.bpm / 60;
}

function animate() {
  cancelAnimationFrame(frame);
  if (playback) {
    const { context, startTime, duration, loopLength } = playback;
    const elapsed = Math.max(0, context.currentTime - startTime);
    cursor = playbackPosition(playback);
    if (!loopLength && elapsed >= duration) {
      stopPlayback();
      rememberView();
    }
    updatePosition();
  }
  if (recording?.since && !busy) {
    if (!capture.recording) {
      void recordTrack(recording.track.id);
      return;
    }
    const elapsed = Math.max(0, (performance.now() - recording.since) / 1000);
    $('record-time').textContent = formatTime(elapsed);
    cursor = recording.start + beatsAtTime(makeTempoTimeline(recording.tempoMap, recording.tempoMap[0].bpm), elapsed);
    if (cursor >= Number($('timeline').dataset.beats)) renderTimeline();
    updatePosition();
    const canvas = $('waveform');
    const context = canvas.getContext('2d');
    const samples = capture.getWaveform();
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.strokeStyle = '#df5432';
    context.lineWidth = 1.7;
    context.beginPath();
    for (let index = 0; index < canvas.width; index++) {
      const sample = samples?.[Math.floor(index / canvas.width * samples.length)] ?? 0;
      const y = canvas.height * (0.5 + sample * 0.46);
      if (index === 0) context.moveTo(index, y);
      else context.lineTo(index, y);
    }
    context.stroke();
  }
  if (playback || recording) frame = requestAnimationFrame(animate);
}

function audioEnvelope(buffer, size = 56, offset = 0) {
  const data = buffer.getChannelData(0);
  const shift = offset * buffer.sampleRate;
  const length = Math.max(1, data.length - shift);
  const envelope = Array.from({ length: size }, (_, index) => {
    const from = Math.max(0, Math.floor(index * length / size + shift));
    const to = Math.min(data.length, Math.floor((index + 1) * length / size + shift));
    let peak = 0;
    for (let sample = from; sample < to; sample += 4) peak = Math.max(peak, Math.abs(data[sample]));
    return peak;
  });
  const peak = Math.max(0.01, ...envelope);
  return envelope.map((value) => Math.round(value / peak * 100) / 100);
}

function melodyNotesInBeats(notes, timeline) {
  return notes.map((note) => ({
    ...note,
    start: beatsAtTime(timeline, note.start),
    duration: beatsAtTime(timeline, note.start + note.duration) - beatsAtTime(timeline, note.start),
    bends: note.bends?.map((bend) => ({
      ...bend, time: beatsAtTime(timeline, note.start + bend.time) - beatsAtTime(timeline, note.start),
    })) ?? [],
  }));
}

async function addAudio(track, blob, start, name, fallbackDuration = 0.5,
  { target = project, id = newId(), bpm = target.bpm, tempoMap, audioBaseOffset = 0, correctionMs = 0, quiet = false } = {}) {
  const timeline = makeTempoTimeline(tempoMap, bpm);
  const clip = { id, start, length: Math.max(0.25, beatsAtTime(timeline, fallbackDuration)), name, notes: [] };
  clip.recordingId = clip.id;
  clip.recordedBpm = timeline[0].bpm;
  const audioOffset = audioBaseOffset + correctionMs / 1000;
  if (audioBaseOffset || correctionMs) Object.assign(clip, { audioBaseOffset, audioOffset, correctionMs, notesOffset: audioOffset });
  if (timeline.length > 1) clip.tempoMap = timeline.map(({ time, bpm }) => ({ time, bpm }));
  const key = audioKey(clip.id);
  let savedAudio = true;
  try {
    await saveRecording(key, blob);
  } catch {
    liveRecordings.set(key, blob);
    savedAudio = false;
  }
  let converted = true;
  try {
    const buffer = await decodeAudio(blob, engine.getContext());
    clip.length = Math.max(0.25, beatsAtTime(timeline, buffer.duration - audioOffset));
    const drumPitch = percussionPitch(track);
    const detected = drumPitch
      ? transcribeRhythm(buffer, drumPitch)
      : transcribeVoice(buffer);
    clip.notes = melodyNotesInBeats(detected, timeline)
      .map((note) => rebaseRecordingNote(note, timeline, 0, audioOffset)).filter(Boolean);
    if (track.instrument === 'voice' || !clip.notes.length) clip.waveform = audioEnvelope(buffer, 56, audioOffset);
  } catch {
    converted = false;
  }
  track.clips.push(clip);
  if (target === project) {
    selectedId = track.id;
    selectedClipId = clip.id;
  }
  const savedProject = persist(target);
  if (quiet) return { savedAudio, savedProject };
  const { notes } = clip;
  if (!savedAudio) notify('Stockage audio local indisponible. Téléchargez la prise pour la conserver.', 9000);
  else if (!converted) notify('La prise originale est conservée. Le navigateur n’a pas pu la convertir.', 8500);
  else if (!notes.length) notify('Prise audio conservée. Aucune note claire détectée.', 6500);
  else notify(`${notes.length} note${notes.length === 1 ? '' : 's'} MIDI · ${track.name}`);
  return { savedAudio, savedProject };
}

async function restoreDrafts() {
  const targetScope = scope();
  const drafts = await getDrafts(targetScope).catch(() => []);
  if (!drafts.length || targetScope !== scope() || adminView || recording || busy) return;
  busy = true;
  let recovered = 0;
  try {
    for (const draft of drafts) {
      const target = session.projects.find(({ id }) => id === draft.projectId);
      const track = target?.tracks.find(({ id }) => id === draft.trackId);
      if (!track) continue;
      const release = await tryLockDraft(draft.id);
      if (!release) continue;
      try {
        if (track.clips.some(({ id }) => id === draft.id)) {
          // A crash between saving the clip and cleaning the draft must not duplicate the take.
          const key = audioKey(draft.id);
          const saved = await loadRecording(key).catch(() => null);
          if (!saved) await saveRecording(key, draft.blob).catch(() => {});
          if (await loadRecording(key).catch(() => null)) await deleteDraft(draft.id).catch(() => {});
          continue;
        }
        const { savedAudio, savedProject } = await addAudio(track, draft.blob, draft.start,
          'Prise récupérée', 0.5, { target, id: draft.id, bpm: draft.bpm, tempoMap: draft.tempoMap,
            audioBaseOffset: draft.audioBaseOffset, correctionMs: draft.correctionMs, quiet: true });
        if (savedProject && savedAudio) await deleteDraft(draft.id).catch(() => {});
        recovered += 1;
      } finally {
        release();
      }
    }
  } finally {
    busy = false;
    applyPendingProjects();
    render();
  }
  if (recovered) notify(recovered === 1 ? 'Une prise interrompue a été récupérée.' : `${recovered} prises interrompues ont été récupérées.`, 8500);
}

async function recordTrack(id) {
  if (countIn) {
    cancelCountIn();
    return;
  }
  if (busy || adminView) return;
  if (recording) {
    const take = recording;
    busy = true;
    stopClick();
    render();
    try {
      const blob = await capture.stop();
      clearTimeout(draftTempoTimer);
      await saveRecordingTempo(take);
      engine.setRecordingMode(false);
      if (!blob.size) throw new Error('La prise est vide. Réessayez.');
      const { savedAudio, savedProject } = await addAudio(take.track, blob, take.start,
        `Prise ${take.track.clips.length + 1}`, (performance.now() - take.since) / 1000,
        { id: take.id, bpm: take.tempoMap[0].bpm, tempoMap: take.tempoMap,
          audioBaseOffset: take.audioBaseOffset, correctionMs: take.correctionMs });
      if (savedAudio && savedProject) await deleteDraft(take.id).catch(() => {});
    } catch (error) {
      notify(error.message || 'Impossible de convertir la prise.', 8500);
    } finally {
      clearTimeout(draftTempoTimer);
      engine.setRecordingMode(false);
      (await take.draftReady)?.();
      recording = undefined;
      cursor = take.start;
      busy = false;
      rememberView();
      applyPendingProjects();
      render();
    }
    return;
  }

  const track = project.tracks.find((candidate) => candidate.id === id);
  if (!track) {
    $('add-dialog').showModal();
    return;
  }

  stopPlayback();
  selectedId = track.id;
  selectedClipId = undefined;
  const start = Math.round(cursor * 4) / 4;
  const takeId = newId();
  const meta = { id: takeId, scope: scope(), projectId: project.id, trackId: track.id,
    start, bpm: project.bpm, createdAt: Date.now() };
  persist();
  const waiting = { track, canceled: false };
  countIn = waiting;
  busy = true;
  $('record-label').textContent = 'Préparation du micro…';
  $('record-time').textContent = '';
  render();
  const draftReady = tryLockDraft(takeId).then(async (release) => {
    if (!release) return null;
    try {
      await startDraft(meta);
      return release;
    } catch {
      release();
      return null;
    }
  }).catch(() => null);
  try {
    engine.setRecordingMode(true);
    const context = await engine.resume();
    if (waiting.canceled) throw new DOMException('Décompte annulé.', 'AbortError');
    capture ??= createVoiceCapture({ audioContext: context });
    await capture.prepare({ echoCancellation: metronomeEnabled || countInBeats > 0 });
    if (waiting.canceled) throw new DOMException('Décompte annulé.', 'AbortError');
    let firstBeat;
    if (countInBeats) {
      waiting.context = context;
      waiting.anchorTime = context.currentTime + 0.035;
      waiting.beats = 0;
      waiting.bpm = project.bpm;
      clickMode = 'countdown';
      await engine.startMetronome({
        bpm: project.bpm, startTime: waiting.anchorTime, duration: countInBeats * secondsPerBeat(),
      });
      while (!waiting.canceled) {
        const progress = waiting.beats + Math.max(0, context.currentTime - waiting.anchorTime) * waiting.bpm / 60;
        firstBeat = waiting.anchorTime + (countInBeats - waiting.beats) * 60 / waiting.bpm;
        if (firstBeat - context.currentTime <= 0.12) break;
        $('record-label').textContent = `Décompte · ${Math.min(countInBeats, Math.floor(progress) + 1)} / ${countInBeats}`;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      if (waiting.canceled) throw new DOMException('Décompte annulé.', 'AbortError');
      stopClick();
    }
    let warned = false;
    const captureStart = await capture.start({
      echoCancellation: metronomeEnabled,
      onChunk: (chunk) => {
        void draftReady.then(async (ready) => {
          try {
            if (!ready) throw new Error('Autosauvegarde audio indisponible.');
            await appendDraftChunk(takeId, chunk);
          } catch {
            if (!warned) notify('La prise est en cours. Terminez-la pour enregistrer l’audio.', 8500);
            warned = true;
          }
        });
      },
    });
    const capturedAt = Number.isFinite(captureStart.startedAt) ? captureStart.startedAt : context.currentTime;
    const reference = firstBeat != null ? Math.max(firstBeat, context.currentTime + 0.025)
      : metronomeEnabled ? context.currentTime + 0.08 : capturedAt;
    const reportedLatency = [captureStart.inputLatency, ...((metronomeEnabled || countInBeats) ? [context.baseLatency, context.outputLatency] : [])]
      .filter((value) => Number.isFinite(value) && value > 0 && value < 0.5).reduce((total, value) => total + value, 0);
    const audioBaseOffset = clamp(reference - capturedAt + reportedLatency, 0, 1.5);
    recording = { id: takeId, track, start, since: performance.now() + (reference - context.currentTime) * 1000,
      audioStart: reference, audioBaseOffset, correctionMs: recordingCorrectionMs,
      tempoMap: [{ time: 0, bpm: project.bpm }], draftReady };
    void saveRecordingTempo(recording);
    $('record-label').textContent = track.name;
    $('record-time').textContent = '00:00';
  } catch (error) {
    if (!waiting.canceled) capture?.cancelPreparation();
    const release = await draftReady;
    if (release) {
      await deleteDraft(takeId).catch(() => {});
      release();
    }
    if (!waiting.canceled) {
      engine.setRecordingMode(false);
      notify(error.name === 'NotAllowedError'
        ? 'Autorisez le micro dans votre navigateur ou utilisez « Importer un audio ».'
        : error.message || 'Micro indisponible. Essayez d’importer un audio.', 8500);
    }
  } finally {
    if (!waiting.canceled) {
      if (countIn === waiting) countIn = undefined;
      busy = false;
      if (!recording) applyPendingProjects();
      render();
      if (recording) {
        if (metronomeEnabled) syncClick();
        animate();
      }
    }
  }
}

function cancelCountIn() {
  if (!countIn) return;
  countIn.canceled = true;
  capture?.cancelPreparation();
  stopClick();
  engine.setRecordingMode(false);
  countIn = undefined;
  busy = false;
  render();
}

async function cleanVoiceTrack(track) {
  const clip = track.clips.find(({ id }) => id === selectedClipId);
  if (!clip?.recordingId || recording || busy || adminView) return;
  if (clip.midiEdited && !window.confirm('Remplacer les notes MIDI modifiées par une nouvelle transcription ?')) return;
  stopPlayback();
  busy = true;
  render();
  try {
    const buffer = await getVoiceAudio(clip, engine.getContext());
    if (!buffer) throw new Error('La prise originale est indisponible.');
    const notes = transcribeVoice(buffer);
    if (!notes.length) throw new Error('Aucune note claire détectée dans cette prise.');
    const timeline = makeTempoTimeline(clip.tempoMap, clip.recordedBpm || project.bpm);
    const offset = clip.audioOffset ?? 0;
    clip.notes = melodyNotesInBeats(notes, timeline)
      .map((note) => rebaseRecordingNote(note, timeline, 0, offset)).filter(Boolean);
    clip.notesOffset = offset;
    clip.midiEdited = true;
    persist();
    notify(`Prise nettoyée · ${notes.length} note${notes.length === 1 ? '' : 's'} MIDI.`);
  } catch (error) {
    notify(error.message || 'La transcription de la prise a échoué.', 8500);
  } finally {
    busy = false;
    applyPendingProjects();
    render();
  }
}

async function previewSelected(original = false) {
  const track = selectedTrack();
  if (!track || recording || busy) return;
  const clip = track.clips.find(({ id }) => id === selectedClipId);
  try {
    if (clip?.recordingId && (original || (!clip.midiEdited && !clip.notes.length))) {
      stopPlayback();
      const context = engine.getContext();
      await engine.resume();
      const buffer = await getVoiceAudio(clip, context);
      if (buffer) {
        if (original) startVoice(context, buffer, context.currentTime);
        else playOriginalCycle(context, [{ track, clip: { ...clip, start: 0 }, buffer }],
          { startTime: context.currentTime + 0.02, offset: 0, duration: clip.length * secondsPerBeat() }, project.bpm);
        return;
      }
      if (original) {
        notify('La prise originale est indisponible.');
        return;
      }
    }
    if (clip?.notes.length) {
      stopPlayback();
      await playTracksInRange([{ ...track, muted: false, clips: [clip] }], {
        fromBeat: clip.start, toBeat: clip.start + clip.length, midiClipId: clip.id,
      });
      return;
    }
    if (clip?.midiEdited && !clip.notes.length) {
      notify('Ce clip ne contient aucune note.');
      return;
    }
    if (trackMeta[track.instrument].drum) {
      await previewDrum(track);
      return;
    }
    const pitch = previews[track.instrument] ?? 60;
    await engine.preview(track.instrument === 'voice' ? 'soft-lead' : track.instrument,
      clamp(pitch + (trackMeta[track.instrument].drum ? 0 : project.transpose + track.transpose), 0, 127),
      { trackId: track.id, glide: track.glide || track.autoGlide, glideTime: track.glideTime });
  } catch (error) {
    notify(error.message || 'Aperçu audio indisponible.');
  }
}

function select(trackId, clipId, { preserveGroup = false } = {}) {
  selectedId = trackId;
  selectedClipId = clipId;
  if (!preserveGroup) selectedClipIds = new Set(clipId ? [clipId] : []);
  rememberView();
  for (const row of $('timeline').querySelectorAll('[data-track-label], [data-lane]')) {
    row.classList.toggle('is-selected', (row.dataset.trackLabel ?? row.dataset.lane) === trackId);
  }
  for (const button of $('timeline').querySelectorAll('[data-select]')) {
    button.setAttribute('aria-pressed', String(button.dataset.select === trackId));
  }
  for (const button of $('timeline').querySelectorAll('[data-clip]')) {
    const selected = selectedClipIds.has(button.dataset.clip);
    button.classList.toggle('is-clip-selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  }
  updateTimelineEditControls();
  renderInspector();
}

function selectAllTimelineClips() {
  if (recording || busy || adminView) return;
  const clips = project.tracks.flatMap((track) => track.clips.map((clip) => ({ track, clip })));
  if (!clips.length) return;
  const primary = clips.find(({ clip }) => clip.id === selectedClipId) ?? clips[0];
  selectedClipIds = new Set(clips.map(({ clip }) => clip.id));
  select(primary.track.id, primary.clip.id, { preserveGroup: true });
}

const pianoRoll = initPianoRoll({
  getHistory() {
    const history = historyFor(project);
    return { undo: Boolean(history.past.length), redo: Boolean(history.future.length) };
  },
  onHistory(direction) {
    const active = editingClip && { ...editingClip };
    if (!active) return;
    restoreProjectHistory(direction);
    const track = project.tracks.find(({ id }) => id === active.trackId);
    const clip = track?.clips.find(({ id }) => id === active.clipId);
    if (clip) editNotes(track, clip, { preserveView: true });
    else pianoRoll.close();
  },
  onChange({ clipId, notes, length, expression, historyMode }) {
    if (adminView || editingClip?.clipId !== clipId || editingClip.projectId !== project.id) return;
    const track = project.tracks.find(({ id }) => id === editingClip.trackId);
    const clip = track?.clips.find(({ id }) => id === clipId);
    if (!clip) return;
    const noteState = JSON.stringify(notes);
    if (noteState !== editingClip.noteState || length !== clip.length) {
      clip.notes = notes;
      clip.length = length;
      clip.midiEdited = true;
      if (clip.recordingId) clip.notesOffset = clip.audioOffset ?? 0;
      // Editing the visible notes commits their quantized timing. Timing effects
      // alone keep the original transcription and the quantization reversible.
      delete clip.quantize;
      editingClip.noteState = noteState;
    }
    if (expression && Object.keys(expression).length) clip.expression = expression;
    else delete clip.expression;
    persist(project, { historyMode });
    renderTimeline();
    renderInspector();
  },
  onPreview(pitch, velocity) {
    const track = project.tracks.find(({ id }) => id === editingClip?.trackId);
    if (!track) return;
    const instrument = track.instrument === 'voice' ? 'soft-lead' : track.instrument;
    const sounded = clamp(pitch + project.transpose + track.transpose, 0, 127);
    void engine.preview(instrument, sounded, { trackId: track.id, velocity }).catch(() => {});
  },
  async onPlay({ scope: listening, clipId }) {
    const track = project.tracks.find(({ id }) => id === editingClip?.trackId);
    const clip = track?.clips.find(({ id }) => id === clipId);
    if (!clip || (listening === 'solo' && !clip.notes.length)) throw new Error('Ce clip ne contient aucune note MIDI à écouter.');
    stopPlayback();
    const tracks = listening === 'solo'
      ? [{ ...track, muted: false, clips: [clip] }]
      : activeTracks().filter(({ id }) => id !== track.id).concat({ ...track, muted: false });
    const timing = await playTracksInRange(tracks, {
      fromBeat: clip.start, toBeat: clip.start + clip.length, midiClipId: clip.id,
    });
    if (timing) {
      playback = timing;
      transportButton();
      if (metronomeEnabled) syncClick();
      animate();
    }
    return timing;
  },
  getPlaybackPosition() {
    return playback ? playbackPosition(playback) : null;
  },
  onTrackControl(key, value) {
    const track = project.tracks.find(({ id }) => id === editingClip?.trackId);
    if (!track || adminView || !['glide', 'autoGlide', 'perfectTune', 'solo'].includes(key)) return false;
    track[key] = value;
    persist();
    renderInspector();
    return true;
  },
  onTempo(bpm) {
    applySetting('bpm', bpm);
    return project.bpm;
  },
  onMetronome(value) {
    metronomeEnabled = value;
    saveTransportModes();
    syncClick();
    return metronomeEnabled;
  },
  onQuantize(grid) {
    const track = project.tracks.find(({ id }) => id === editingClip?.trackId);
    const clip = track?.clips.find(({ id }) => id === editingClip?.clipId);
    if (!clip || adminView || (grid != null && !QUANTIZE_DIVISIONS.includes(grid))) return;
    if (grid == null) delete clip.quantize;
    else clip.quantize = grid;
    persist();
    editNotes(track, clip, { preserveView: true });
  },
  onStop() { stopPlayback(); },
  onNavigate(direction) {
    const track = project.tracks.find(({ id }) => id === editingClip?.trackId);
    if (!track) return;
    const ordered = orderedClips(track);
    const index = ordered.findIndex(({ id }) => id === editingClip.clipId);
    const clip = ordered[index + direction];
    if (clip) editNotes(track, clip);
  },
  onClose() {
    editingClip = undefined;
    stopPlayback();
    applyPendingProjects();
  },
});

function drumRows(start) {
  return project.tracks.filter((track) => trackMeta[track.instrument].drum).map((track) => {
    const { color, tint, ink } = trackMeta[track.instrument];
    const hits = track.clips.flatMap((clip) => arrangeClip(clip, track, { bpm: project.bpm }).flatMap((note) => {
      const time = clip.start + note.start - start;
      return time >= -1e-7 && time < 16 ? [{ start: Math.max(0, time), velocity: note.velocity ?? 92 }] : [];
    }));
    return { id: track.id, name: track.name, color, tint, ink, hits };
  });
}

function replaceStepNotes(clip, notes) {
  clip.notes = notes.sort((first, second) => first.start - second.start);
  clip.midiEdited = true;
  if (clip.recordingId) clip.notesOffset = clip.audioOffset ?? 0;
  delete clip.quantize;
  delete clip.expression;
}

function editDrumStep({ trackId, start: time, step, velocity }) {
  if (!drumPattern || adminView || recording || busy || drumPattern.projectId !== project.id) return false;
  const track = project.tracks.find(({ id }) => id === trackId);
  const pitch = track && percussionPitch(track);
  if (!pitch || !Number.isFinite(time) || !Number.isFinite(step) || step <= 0) return false;
  const beat = drumPattern.start + time;
  const cell = Math.floor((time + 1e-7) / step);
  let target;
  for (const clip of track.clips) {
    if (clip.start >= beat + step || clip.start + clip.length <= beat) continue;
    const notes = arrangeClip(clip, track, { bpm: project.bpm });
    const updated = notes.filter((note) => Math.floor((clip.start + note.start - drumPattern.start + 1e-7) / step) !== cell);
    if (updated.length === notes.length) continue;
    replaceStepNotes(clip, updated);
    if (clip.start <= beat) target ??= clip;
  }
  if (velocity) {
    target ??= track.clips.find((clip) => clip.start <= beat && beat < clip.start + clip.length);
    if (!target) {
      target = { id: newId(), start: drumPattern.start, length: Math.max(4, Math.ceil((time + step) / 4) * 4),
        name: 'Pattern', notes: [], midiEdited: true };
      track.clips.push(target);
    }
    const position = beat - target.start;
    const duration = Math.min(step * 0.72, target.length - position);
    const notes = arrangeClip(target, track, { bpm: project.bpm });
    replaceStepNotes(target, [...notes, { pitch, start: position, duration, velocity, bends: [] }]);
  }
  selectedId = track.id;
  selectedClipId = target?.id;
  persist();
  renderTimeline();
  renderInspector();
  drumSequencer.update(drumRows(drumPattern.start));
  return true;
}

const drumSequencer = initDrumSequencer({
  onToggle: editDrumStep,
  getHistory() {
    const history = historyFor(project);
    return { undo: Boolean(history.past.length), redo: Boolean(history.future.length) };
  },
  onHistory(direction) {
    restoreProjectHistory(direction);
    if (drumPattern) drumSequencer.update(drumRows(drumPattern.start));
  },
  onPreview(trackId, velocity) {
    const track = project.tracks.find(({ id }) => id === trackId);
    if (track) void previewDrum(track, velocity).catch(() => notify('Le son est indisponible.'));
  },
  async onPlay({ start, length }) {
    if (!drumPattern) return false;
    stopPlayback();
    const request = playbackRequest;
    const duration = length * secondsPerBeat();
    const offset = start * secondsPerBeat();
    const context = await engine.resume();
    const tracks = activeTracks(project.tracks.filter((track) => trackMeta[track.instrument].drum));
    const pattern = noteTracks(tracks).map((track) => ({
      ...track, notes: track.notes.filter((note) => note.start >= offset - 1e-7 && note.start < offset + duration - 1e-7),
    }));
    const synth = await withKitBuffers(pattern, context);
    if (!drumPattern || request !== playbackRequest) return false;
    if (!synth.some((track) => track.notes.length)) throw new Error('Ajoutez une frappe sur une piste audible pour écouter la séquence.');
    const timing = await engine.play(synth, { offset, duration });
    return Boolean(timing && request === playbackRequest);
  },
  onStop() { stopPlayback(); },
  onNavigate(start) {
    if (!drumPattern || drumPattern.projectId !== project.id) return false;
    drumPattern.start = start;
    cursor = start;
    rememberView();
    updatePosition();
    return drumRows(start);
  },
  onClose() {
    drumPattern = undefined;
    stopPlayback();
    applyPendingProjects();
  },
});

function editDrums(track, clip) {
  if (recording || busy || !trackMeta[track?.instrument]?.drum) return;
  stopPlayback();
  select(track.id, clip?.id);
  const start = clip?.start ?? Math.floor(cursor / 4) * 4;
  drumPattern = { start, projectId: project.id };
  drumSequencer.open({
    start, length: clip?.length ?? 4, bpm: project.bpm, tracks: drumRows(start),
    readOnly: Boolean(adminView),
  });
}

const orderedClips = (track) => [...track.clips].sort((first, second) => first.start - second.start);

function editNotes(track, clip, { preserveView = false } = {}) {
  if (!track || !clip || recording || busy) return;
  if (trackMeta[track.instrument].drum) {
    editDrums(track, clip);
    return;
  }
  stopPlayback();
  cursor = clip.start;
  updatePosition();
  select(track.id, clip.id);
  const ordered = orderedClips(track);
  const index = ordered.findIndex(({ id }) => id === clip.id);
  const notes = arrangeClip({ ...clip, expression: undefined }, { ...track, autoGlide: false, perfectTune: false }, { bpm: project.bpm });
  editingClip = { projectId: project.id, trackId: track.id, clipId: clip.id, noteState: JSON.stringify(notes) };
  pianoRoll.open({
    clipId: clip.id, clipName: clip.name, trackName: track.name, clipStart: clip.start,
    length: clip.length, bpm: project.bpm, expression: clip.expression, notes,
    grid: clip.quantize ?? track.quantizeGrid ?? 16, readOnly: Boolean(adminView),
    hasPrevious: index > 0, hasNext: index < ordered.length - 1,
    trackOptions: { glide: track.glide, autoGlide: track.autoGlide, perfectTune: track.perfectTune, solo: track.solo },
    quantized: Boolean(clip.quantize), metronome: metronomeEnabled, preserveView,
  });
}

function makeMidiClip(track) {
  if (!track || recording || busy || adminView) return;
  const clip = {
    id: newId(), name: `Clip MIDI ${track.clips.length + 1}`, start: Math.round(cursor * 4) / 4,
    length: 4, notes: [], midiEdited: true,
  };
  track.clips.push(clip);
  renderTimeline();
  editNotes(track, clip);
  persist();
}

function seek(beat) {
  if (recording || busy) return;
  stopPlayback();
  cursor = Math.max(0, beat);
  rememberView();
  updatePosition();
}

function renderProjects() {
  $('project-options').innerHTML = session.projects.map((idea) => `<button type="button" class="project-option" data-project="${idea.id}" aria-current="${idea.id === project.id}">
    ${icon('folder')}<span><strong>${escapeHtml(idea.name)}</strong><small>${idea.bpm} BPM · ${idea.tracks.length} piste${idea.tracks.length === 1 ? '' : 's'}</small></span>${idea.id === project.id ? '<i></i>' : ''}
  </button>`).join('');
}

function openProject(idea) {
  stopPlayback(true);
  project = idea;
  session.activeId = idea.id;
  restoreView();
  if ($('projects-dialog').open) $('projects-dialog').close();
  persist(null);
  render();
  $('timeline-scroll').scrollTo(0, 0);
}

function saveRecordingTempo(take) {
  const changes = take.tempoMap.map(({ time, bpm }) => ({ time, bpm }));
  const timing = { audioBaseOffset: take.audioBaseOffset, correctionMs: take.correctionMs };
  return take.draftReady.then((release) => release ? updateDraftTempo(take.id, changes, timing) : undefined)
    .catch(() => notify('La sauvegarde de la prise est indisponible.', 8500));
}

function markRecordingTempo(bpm) {
  const elapsed = Math.max(0, (performance.now() - recording.since) / 1000);
  const previous = recording.tempoMap.at(-1);
  if (elapsed <= previous.time) previous.bpm = bpm;
  else recording.tempoMap.push({ time: elapsed, bpm });
  clearTimeout(draftTempoTimer);
  const take = recording;
  draftTempoTimer = setTimeout(() => { void saveRecordingTempo(take); }, 100);
}

function schedulePlaybackRetime() {
  playbackRequest += 1;
  if (retimeTimer) return;
  retimeTimer = setTimeout(async () => {
    retimeTimer = undefined;
    const current = playback;
    if (!current) return;
    const request = playbackRequest;
    try {
      const timing = await playTracksInRange(current.tracks, {
        fromBeat: playbackPosition(current), toBeat: current.toBeat, loop: current.loop,
        allowSilent: metronomeEnabled || !current.hasAudio,
        preparedOriginals: current.originals, midiClipId: current.midiClipId, retime: true,
        resolvePosition: () => playback ? playbackPosition(playback, playback.context.currentTime + 0.035) : 0,
      });
      if (request === playbackRequest && playback && timing) playback = timing;
    } catch (error) {
      if (request !== playbackRequest) return;
      stopPlayback();
      notify(error.message || 'La lecture a échoué.');
    }
  }, 70);
}

function applySetting(key, value, { preserveInput = false } = {}) {
  if ((busy && !(countIn && key === 'bpm')) || adminView || (recording && key !== 'bpm')) {
    $(key).value = project[key];
    return;
  }
  const min = Number($(key).min);
  const max = Number($(key).max);
  const next = Number.isFinite(value) ? clamp(Math.round(value), min, max) : project[key];
  if (next === project[key]) {
    if (!preserveInput) $(key).value = next;
    return;
  }

  if (key === 'bpm') {
    const now = playback?.context.currentTime;
    const position = playback ? playbackPosition(playback, now) : cursor;
    const restartPending = startingPlayback && !playback;
    if (countIn?.context) {
      const now = countIn.context.currentTime;
      countIn.beats += Math.max(0, now - countIn.anchorTime) * countIn.bpm / 60;
      countIn.anchorTime = Math.max(now, countIn.anchorTime);
      countIn.bpm = next;
    }
    if (recording) markRecordingTempo(next);
    project.bpm = next;

    if (playback) {
      const beat = 60 / next;
      playback.offset = position * beat;
      playback.startTime = now;
      playback.bpm = next;
      playback.duration = Math.max(0, playback.toBeat - position) * beat;
      playback.loopLength = playback.loop ? playback.toBeat * beat : undefined;
      cursor = position;
      schedulePlaybackRetime();
    } else if (restartPending) {
      stopPlayback();
      void togglePlayback();
    }

    if (clickMode && !engine.setMetronomeTempo(next)) syncClick();
    if (!preserveInput) $('bpm').value = next;
    updatePosition();
    persist();
    return;
  }

  project[key] = next;
  stopPlayback();
  persist();
  render();
}

function exportPlan(scope) {
  if (recording || busy) throw new Error('Terminez la prise en cours avant d’exporter.');
  const source = structuredClone(project);
  const track = scope === 'track' ? source.tracks.find(({ id }) => id === selectedId) : undefined;
  if (scope === 'track' && !track) throw new Error('Sélectionnez une piste à exporter.');
  return { source, track, stem: exportStem(source, track) };
}

function makeMidi({ source, track, stem }) {
  const selected = track ? [track] : source.tracks;
  const tracks = noteTracks(selected, source).map((part, index) => ({
    ...part, instrument: selected[index].instrument,
  }));
  if (!tracks.some(({ notes }) => notes.length)) {
    throw new Error('Aucune note MIDI à exporter pour cette sélection.');
  }
  const midi = createMidiFile(tracks, { tempo: source.bpm });
  return new File([midi], `${stem}.mid`, { type: 'audio/midi' });
}

async function makeMp3({ source, track, stem }, onProgress) {
  const tracks = track ? [{ ...track, muted: false }] : activeTracks(source.tracks);
  const beat = 60 / source.bpm;
  const duration = endBeat(track ? tracks : source.tracks) * beat;
  if (!duration || !tracks.some(({ clips }) => clips.length)) {
    throw new Error('Aucun son à exporter pour cette sélection.');
  }
  onProgress(0.08);
  const context = engine.getContext();
  const originals = await loadOriginalAudio(tracks, context, { projectId: source.id });
  const synthTracks = await withKitBuffers(synthesizedTracks(tracks, originals, source), context, source.id);
  if (!originals.length && !synthTracks.some(({ notes }) => notes.length)) {
    throw new Error('Aucun son à exporter pour cette sélection.');
  }
  const recordings = originals.flatMap(({ track, clip, buffer }) =>
    recordingSections(clip, buffer, source.bpm).map((section) => ({ ...section, volume: track.volume ?? 1 })));
  onProgress(0.22);
  const mix = await renderInstrumentMix(synthTracks, { duration, recordings });
  onProgress(0.5);
  const mp3 = await encodeMp3(mix, { onProgress: (fraction) => onProgress(0.5 + fraction * 0.5) });
  return new File([mp3], `${stem}.mp3`, { type: 'audio/mpeg' });
}

async function makeExportFile(scope, format, onProgress = () => {}) {
  const plan = exportPlan(scope);
  return format === 'midi' ? makeMidi(plan) : makeMp3(plan, onProgress);
}

async function makeExportBundle(scope, onProgress = () => {}) {
  const plan = exportPlan(scope);
  const { source, track, stem } = plan;
  const selected = track ? [track] : source.tracks;
  const hasMidi = selected.some(({ clips }) => clips.some(({ notes }) => notes.length));
  const files = hasMidi ? [makeMidi(plan)] : [];
  files.push(await makeMp3(plan, (fraction) => onProgress(fraction * 0.92)));
  const zip = await makeZip(files.map((file) => ({ name: `${stem}/${file.name}`, blob: file })));
  onProgress(1);
  return new File([zip], `${stem}.zip`, { type: 'application/zip' });
}

function downloadFile(blob, filename) {
  const url = URL.createObjectURL(blob);
  const download = document.createElement('a');
  download.href = url;
  download.download = filename.replace(/[\\/:*?"<>|]/g, '-');
  document.body.append(download);
  download.click();
  download.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

async function downloadRecording(track) {
  try {
    const clip = track.clips.find(({ id }) => id === selectedClipId);
    const blob = clip?.recordingId ? await getRecording(clip) : undefined;
    if (!blob) throw new Error('La prise originale est indisponible.');
    const subtype = blob.type.split(/[;/]/)[1];
    const extension = ({ mp4: 'm4a', mpeg: 'mp3', 'x-wav': 'wav' })[subtype] ?? subtype;
    const filename = blob.name || `${clip.name}.${extension || 'audio'}`;
    downloadFile(blob, filename);
  } catch (error) {
    notify(error.message || 'Le téléchargement audio a échoué.');
  }
}

$('undo-project').addEventListener('click', () => restoreProjectHistory('undo'));
$('redo-project').addEventListener('click', () => restoreProjectHistory('redo'));
$('play').addEventListener('click', togglePlayback);
$('metronome').addEventListener('click', () => {
  metronomeEnabled = !metronomeEnabled;
  saveTransportModes();
  if (recording && !busy) void capture.setEchoCancellation(metronomeEnabled);
  syncClick();
});
$('loop').addEventListener('click', () => {
  loopEnabled = !loopEnabled;
  saveTransportModes();
  if (!playback && !startingPlayback) return;
  stopPlayback();
  void togglePlayback();
});
$('stop').addEventListener('click', () => {
  if (countIn) {
    cancelCountIn();
    return;
  }
  if (!recording && !busy) {
    stopPlayback(true);
    rememberView();
  }
});
$('record').addEventListener('click', () => recordTrack(selectedId));
$('count-in').addEventListener('change', (event) => {
  const value = Number(event.target.value);
  if ([0, 4, 8].includes(value)) {
    countInBeats = value;
    savePreference('count-in', value);
  }
});
let timingClip;
let timingRequest = 0;
$('timing-settings').addEventListener('click', () => {
  if (recording || busy || adminView) return;
  timingRequest += 1;
  const track = selectedTrack();
  const clip = track?.clips.find(({ id }) => id === selectedClipId);
  timingClip = clip?.recordingId ? { projectId: project.id, trackId: track.id, clipId: clip.id } : undefined;
  $('timing-default').value = String(recordingCorrectionMs);
  $('timing-clip-group').hidden = !timingClip;
  $('timing-clip-empty').hidden = Boolean(timingClip);
  if (timingClip) {
    $('timing-clip-label').textContent = `Prise : ${clip.name}`;
    $('timing-clip').value = String(clip.correctionMs ?? 0);
  }
  $('timing-dialog').showModal();
});
$('timing-default').addEventListener('change', (event) => {
  const value = event.target.valueAsNumber;
  recordingCorrectionMs = Number.isFinite(value) ? clamp(Math.round(value), -250, 500) : recordingCorrectionMs;
  event.target.value = String(recordingCorrectionMs);
  savePreference('recording-correction-ms', recordingCorrectionMs);
});
$('timing-clip').addEventListener('change', async (event) => {
  const token = ++timingRequest;
  const target = timingClip && { ...timingClip };
  const value = event.target.valueAsNumber;
  if (!target || !Number.isFinite(value) || adminView) return;
  const correction = clamp(Math.round(value), -250, 500);
  event.target.value = String(correction);
  const track = project.tracks.find(({ id }) => id === target.trackId);
  const clip = track?.clips.find(({ id }) => id === target.clipId);
  if (!clip || target.projectId !== project.id || correction === (clip.correctionMs ?? 0)) return;
  let buffer;
  try { buffer = await getVoiceAudio(clip, engine.getContext()); } catch { /* MIDI can still be adjusted. */ }
  if (token !== timingRequest || project.id !== target.projectId || !project.tracks.includes(track) || !track.clips.includes(clip)) return;
  stopPlayback();
  clip.audioBaseOffset ??= 0;
  clip.correctionMs = correction;
  clip.audioOffset = clip.audioBaseOffset + correction / 1000;
  const timeline = makeTempoTimeline(clip.tempoMap, clip.recordedBpm || project.bpm);
  const notes = clip.notes.map((note) => rebaseRecordingNote(note, timeline, clip.notesOffset ?? 0, clip.audioOffset)).filter(Boolean);
  clip.length = Math.max(clip.length, buffer ? beatsAtTime(timeline, buffer.duration - clip.audioOffset) : 0,
    ...notes.map((note) => note.start + note.duration));
  clip.length = Math.min(clip.length, 16_384 - clip.start);
  if (buffer && clip.waveform) clip.waveform = audioEnvelope(buffer, 56, clip.audioOffset);
  persist();
  renderTimeline();
  renderInspector();
});
const exportsDialog = initExportDialog({
  getSelection: () => ({
    projectName: project.name, trackName: selectedTrack()?.name, hasTrack: Boolean(selectedTrack()),
  }),
  makeFile: makeExportFile,
  makeBundle: makeExportBundle,
  sendZip: shareZip,
  downloadFile,
});
$('export').addEventListener('click', () => {
  if (recording || busy) notify('Terminez la prise en cours avant d’exporter.');
  else exportsDialog.open();
});
$('open-projects').addEventListener('click', () => {
  if (recording || busy || adminView) return;
  renderProjects();
  $('projects-dialog').showModal();
});
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.querySelector('[data-close]')?.addEventListener('click', () => dialog.close());
}

$('instrument-options').innerHTML = Object.entries(trackMeta).filter(([id]) => id !== 'drum-sample').map(([id, meta]) => `<button type="button" class="instrument-option" data-instrument="${id}" style="${styles(meta)}">
  <span class="instrument-icon">${icon(meta.icon)}</span><span><strong>${meta.name}</strong><small>${id === 'voice' ? 'Audio + MIDI' : meta.drum ? 'Percussion' : 'Instrument virtuel'}</small></span>${icon('plus')}
</button>`).join('');

$('add-dialog').addEventListener('click', (event) => {
  const option = event.target.closest('[data-instrument]');
  if (!option) return;
  const track = makeTrack(option.dataset.instrument);
  project.tracks.push(track);
  selectedId = track.id;
  selectedClipId = undefined;
  persist();
  render();
  $('add-dialog').close();
  const row = $('timeline').querySelector(`[data-track-label="${track.id}"]`);
  const scroller = $('timeline-scroll');
  const bottom = row.offsetTop + row.offsetHeight;
  if (bottom > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = bottom - scroller.clientHeight;
});

$('project-options').addEventListener('click', (event) => {
  const button = event.target.closest('[data-project]');
  if (button) openProject(session.projects.find(({ id }) => id === button.dataset.project));
});
$('new-project').addEventListener('submit', (event) => {
  event.preventDefault();
  const name = $('new-name').value.trim();
  if (!name) return;
  const idea = makeProject(name);
  session.projects.push(idea);
  $('new-project').reset();
  openProject(idea);
  persist(idea);
});

document.querySelector('.transport-settings').addEventListener('click', (event) => {
  const button = event.target.closest('[data-step]');
  if (button) applySetting(button.dataset.step, project[button.dataset.step] + Number(button.dataset.delta));
});
$('bpm').addEventListener('input', (event) => {
  const value = event.target.valueAsNumber;
  if (Number.isFinite(value) && value >= 30 && value <= 300) {
    applySetting('bpm', value, { preserveInput: true });
  }
});
for (const key of ['bpm', 'transpose']) {
  $(key).addEventListener('change', (event) => applySetting(key, event.target.valueAsNumber));
  $(key).addEventListener('keydown', (event) => {
    if (event.key === 'Enter') event.target.blur();
  });
}

let bpmGesture;
$('bpm').addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || (busy && !countIn) || adminView) return;
  event.preventDefault();
  const field = event.currentTarget;
  field.setPointerCapture(event.pointerId);
  bpmGesture = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, bpm: project.bpm, moved: false };
});
$('bpm').addEventListener('pointermove', (event) => {
  if (!bpmGesture || bpmGesture.pointerId !== event.pointerId) return;
  const horizontal = event.clientX - bpmGesture.x;
  const vertical = bpmGesture.y - event.clientY;
  if (!bpmGesture.moved && Math.max(Math.abs(horizontal), Math.abs(vertical)) < 4) return;
  if (!bpmGesture.moved) {
    bpmGesture.moved = true;
    historyGroup = { id: project.id, captured: false };
    event.currentTarget.classList.add('is-dragging');
  }
  const distance = Math.abs(horizontal) >= Math.abs(vertical) ? horizontal : vertical;
  applySetting('bpm', bpmGesture.bpm + Math.round(distance / 3));
});
function finishBpmGesture(event, canceled = false) {
  if (!bpmGesture || bpmGesture.pointerId !== event.pointerId) return;
  const { moved } = bpmGesture;
  bpmGesture = undefined;
  historyGroup = undefined;
  event.currentTarget.classList.remove('is-dragging');
  if (!canceled && !moved) {
    event.currentTarget.focus();
    event.currentTarget.select();
  }
}
$('bpm').addEventListener('pointerup', finishBpmGesture);
$('bpm').addEventListener('pointercancel', (event) => finishBpmGesture(event, true));
$('bpm').addEventListener('lostpointercapture', (event) => finishBpmGesture(event, true));

$('timeline-move').addEventListener('click', () => {
  if (recording || busy || adminView) return;
  timelineMoveEnabled = !timelineMoveEnabled;
  $('timeline').classList.toggle('is-move-mode', timelineMoveEnabled);
  updateTimelineEditControls();
});
$('timeline-select-all').addEventListener('click', selectAllTimelineClips);

let drag;
let movedClip = false;
$('timeline').addEventListener('pointerdown', (event) => {
  const button = event.target.closest('[data-clip]');
  if (!button || !timelineMoveEnabled || event.button !== 0 || !event.isPrimary || recording || busy || adminView) return;
  const track = project.tracks.find(({ id }) => id === button.dataset.track);
  const clip = track?.clips.find(({ id }) => id === button.dataset.clip);
  if (!clip) return;
  const group = selectedClipIds.has(clip.id) ? new Set(selectedClipIds)
    : event.shiftKey || event.ctrlKey || event.metaKey ? new Set([...selectedClipIds, clip.id]) : new Set([clip.id]);
  const nodes = new Map([...$('timeline').querySelectorAll('[data-clip]')].map((node) => [node.dataset.clip, node]));
  const clips = project.tracks.flatMap((part) => part.clips
    .filter((item) => group.has(item.id))
    .map((item) => ({ clip: item, button: nodes.get(item.id), start: item.start })));
  drag = { pointerId: event.pointerId, clip, track, clips, x: event.clientX, start: clip.start,
    width: button.parentElement.clientWidth, beats: Number($('timeline').dataset.beats), started: false, changed: false, delta: 0 };
  button.setPointerCapture(event.pointerId);
});
window.addEventListener('pointermove', (event) => {
  if (!drag || event.pointerId !== drag.pointerId) return;
  const distance = event.clientX - drag.x;
  if (!drag.started && Math.abs(distance) < 4) return;
  if (!drag.started) {
    if (playback || startingPlayback) stopPlayback();
    selectedClipIds = new Set(drag.clips.map(({ clip }) => clip.id));
    select(drag.track.id, drag.clip.id, { preserveGroup: true });
    drag.started = true;
  }
  movedClip = true;
  const next = Math.round((drag.start + distance / drag.width * drag.beats) * 4) / 4;
  const min = -Math.min(...drag.clips.map(({ start }) => start));
  const max = Math.min(...drag.clips.map(({ clip, start }) => drag.beats - start - clip.length));
  const delta = clamp(next - drag.start, min, Math.max(0, max));
  drag.delta = delta;
  drag.changed = Math.abs(delta) > 1e-7;
  for (const item of drag.clips) {
    item.button?.style.setProperty('--clip-left', `${(item.start + delta) / drag.beats * 100}%`);
  }
});
window.addEventListener('pointerup', (event) => {
  if (!drag || event.pointerId !== drag.pointerId) return;
  if (drag.changed) {
    for (const item of drag.clips) item.clip.start = item.start + drag.delta;
    cursor = drag.clip.start;
    persist();
    updatePosition();
    select(drag.track.id, drag.clip.id, { preserveGroup: true });
  }
  if (drag.started) setTimeout(() => { movedClip = false; }, 0);
  drag = undefined;
  applyPendingProjects();
});
window.addEventListener('pointercancel', (event) => {
  if (!drag || event.pointerId !== drag.pointerId) return;
  if (drag.started) {
    renderTimeline();
  }
  drag = undefined;
  movedClip = false;
  applyPendingProjects();
});

$('timeline').addEventListener('click', (event) => {
  const target = event.target;
  if (target.closest('#add-track, [data-add]')) {
    if (!recording && !busy && !adminView) $('add-dialog').showModal();
    return;
  }
  const record = target.closest('[data-record]');
  if (record) {
    if (!recording || recording.track.id === record.dataset.record) recordTrack(record.dataset.record);
    else notify('Terminez la prise en cours avant de changer de piste.');
    return;
  }
  if (recording || busy || movedClip) return;
  const mute = target.closest('[data-mute]');
  if (mute && !adminView) {
    const track = project.tracks.find(({ id }) => id === mute.dataset.mute);
    track.muted = !track.muted;
    stopPlayback();
    persist();
    renderTimeline();
    return;
  }
  const track = target.closest('[data-select]');
  if (track) {
    select(track.dataset.select);
    return;
  }
  const clip = target.closest('[data-clip]');
  if (clip) {
    const track = project.tracks.find(({ id }) => id === clip.dataset.track);
    const item = track.clips.find(({ id }) => id === clip.dataset.clip);
    seek(item.start);
    if (event.shiftKey || event.ctrlKey || event.metaKey) {
      if (selectedClipIds.has(item.id)) selectedClipIds.delete(item.id);
      else selectedClipIds.add(item.id);
      const primary = selectedClipIds.has(item.id) ? { track, clip: item }
        : project.tracks.flatMap((part) => part.clips.map((candidate) => ({ track: part, clip: candidate })))
          .find(({ clip: candidate }) => selectedClipIds.has(candidate.id));
      select(primary?.track.id ?? track.id, primary?.clip.id, { preserveGroup: true });
    } else select(track.id, item.id);
    return;
  }
  const bar = target.closest('[data-bar]');
  if (bar) {
    seek(Number(bar.dataset.bar) * 4);
    return;
  }
  const lane = target.closest('[data-lane]');
  if (lane) {
    const bounds = lane.getBoundingClientRect();
    const beat = (event.clientX - bounds.left) / bounds.width * Number($('timeline').dataset.beats);
    seek(Math.floor(beat * 4) / 4);
    select(lane.dataset.lane);
  }
});

$('timeline').addEventListener('dblclick', (event) => {
  const button = event.target.closest('[data-clip]');
  if (button) {
    const track = project.tracks.find(({ id }) => id === button.dataset.track);
    editNotes(track, track?.clips.find(({ id }) => id === button.dataset.clip));
  }
});

$('perfect-tune').addEventListener('click', () => {
  const track = selectedTrack();
  if (!track || trackMeta[track.instrument].drum || adminView || recording || busy) return;
  track.perfectTune = !track.perfectTune;
  stopPlayback();
  persist();
  render();
  if (track.perfectTune && !track.clips.some((clip) => clip.notes.length)) {
    notify('Perfect Tune corrigera les notes MIDI dès qu’une mélodie sera détectée.');
  }
});

$('inspector').addEventListener('change', (event) => {
  if (recording || busy || adminView) return;
  const track = selectedTrack();
  if (!track) return;
  if (event.target.id === 'quantize-grid') {
    track.quantizeGrid = Number(event.target.value);
    persist();
  }
  if (event.target.id === 'glide-time') {
    track.glideTime = event.target.valueAsNumber;
    stopPlayback();
    persist();
  }
});
$('inspector').addEventListener('input', (event) => {
  if (event.target.id === 'glide-time') {
    event.target.nextElementSibling.value = `${Math.round(event.target.valueAsNumber * 1000)} ms`;
  }
});
$('inspector').addEventListener('click', (event) => {
  if (recording || busy) return;
  const track = selectedTrack();
  if (!track) return;
  if (event.target.closest('[data-preview]')) void previewSelected();
  if (event.target.closest('[data-preview-original]')) void previewSelected(true);
  if (event.target.closest('[data-clean-voice]')) void cleanVoiceTrack(track);
  if (event.target.closest('[data-download-audio]')) void downloadRecording(track);
  if (event.target.closest('[data-edit-notes]')) editNotes(track, track.clips.find(({ id }) => id === selectedClipId));
  if (event.target.closest('[data-edit-drums]')) editDrums(track, track.clips.find(({ id }) => id === selectedClipId));
  if (adminView) return;
  if (event.target.closest('[data-new-midi]')) makeMidiClip(track);
  if (event.target.closest('#glide, #auto-glide')) {
    const settings = { glide: 'glide', 'auto-glide': 'autoGlide' };
    const setting = settings[event.target.closest('button').id];
    track[setting] = !track[setting];
    stopPlayback();
    persist();
    render();
  }
  if (event.target.closest('[data-quantize], [data-clear-quantize]')) {
    const clear = Boolean(event.target.closest('[data-clear-quantize]'));
    const clips = track.clips.filter((clip) => clip.notes.length && (!selectedClipId || clip.id === selectedClipId));
    const grid = Number($('quantize-grid').value);
    if (!clips.length || !QUANTIZE_DIVISIONS.includes(grid)) return;
    for (const clip of clips) {
      if (clear) delete clip.quantize;
      else clip.quantize = grid;
    }
    stopPlayback();
    persist();
    render();
    notify(clear ? 'Quantisation retirée.' : `Quantisation appliquée à 1/${grid}.`);
  }
  if (event.target.closest('[data-import]')) $('audio-file').click();
  if (event.target.closest('[data-voice-midi]')) {
    track.playMidi = !track.playMidi;
    stopPlayback();
    persist();
    renderInspector();
  }
  if (event.target.closest('[data-solo]')) {
    track.solo = !track.solo;
    stopPlayback();
    persist();
    render();
  }
  if (event.target.closest('[data-delete-clip]')) {
    const clip = track.clips.find(({ id }) => id === selectedClipId);
    if (!clip || !window.confirm(`Supprimer « ${clip.name} » ?`)) return;
    stopPlayback();
    track.clips = track.clips.filter(({ id }) => id !== clip.id);
    selectedClipId = undefined;
    persist();
    render();
  }
});

$('upload-drum-kit').addEventListener('click', () => {
  if (!recording && !busy && !adminView) $('drum-kit-files').click();
});

$('drum-kit-files').addEventListener('change', async (event) => {
  const files = Array.from(event.target.files ?? []);
  event.target.value = '';
  if (!files.length || recording || busy || adminView) return;
  const available = 128 - project.tracks.length;
  if (available <= 0) {
    notify('Ce projet a atteint sa limite de pistes.');
    return;
  }
  stopPlayback();
  busy = true;
  render();
  const imported = [];
  let message;
  try {
    const context = engine.getContext();
    const { sounds, rejected } = await readDrumKit(files, { decode: (audio) => decodeAudio(audio, context) });
    let storageError = false;
    for (const sound of sounds.slice(0, available)) {
      const track = makeTrack('drum-sample');
      const sampleId = newId();
      const key = audioKey(sampleId);
      Object.assign(track, { sampleId, name: sound.name, drumPitch: sound.drumPitch });
      try {
        await saveRecording(key, sound.blob);
      } catch {
        liveRecordings.set(key, sound.blob);
        storageError = true;
      }
      project.tracks.push(track);
      imported.push(track);
    }
    if (imported.length) {
      selectedId = imported[0].id;
      selectedClipId = undefined;
      persist();
    }
    const skipped = rejected.length + sounds.length - imported.length;
    const firstRejection = rejected[0]?.message ?? rejected[0];
    message = imported.length
      ? `${imported.length} son${imported.length === 1 ? '' : 's'} importé${imported.length === 1 ? '' : 's'}${skipped ? ` · ${skipped} ignoré${skipped === 1 ? '' : 's'}` : ''}.`
      : firstRejection || 'Aucun son compatible dans ce kit.';
    if (storageError) message += ' Certains sons restent en mémoire pour cette session.';
  } catch (error) {
    message = error.message || 'Le kit n’a pas pu être importé.';
  } finally {
    busy = false;
    applyPendingProjects();
    render();
    if (message) notify(message, 8500);
    if (imported.length) {
      const scroller = $('timeline-scroll');
      const row = $('timeline').querySelector(`[data-track-label="${imported[0].id}"]`);
      if (row && row.offsetTop + row.offsetHeight > scroller.scrollTop + scroller.clientHeight) {
        scroller.scrollTop = row.offsetTop + row.offsetHeight - scroller.clientHeight;
      }
      editDrums(imported[0]);
    }
  }
});

$('audio-file').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  const track = selectedTrack();
  if (!file || !track || busy || recording || adminView) return;
  stopPlayback();
  busy = true;
  render();
  try {
    await addAudio(track, file, Math.round(cursor * 4) / 4, file.name.replace(/\.[^.]+$/, '').slice(0, 60));
  } catch (error) {
    notify(error.message || 'Ce fichier audio n’a pas pu être importé.', 8500);
  } finally {
    busy = false;
    applyPendingProjects();
    render();
  }
});

document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && !event.target.closest('input, textarea, select, dialog, [contenteditable]')) {
    const key = event.key.toLowerCase();
    if (key === 'a' && !event.altKey) {
      event.preventDefault();
      selectAllTimelineClips();
      return;
    }
    if (key === 'z' || key === 'y') {
      event.preventDefault();
      restoreProjectHistory(key === 'y' || event.shiftKey ? 'redo' : 'undo');
      return;
    }
  }
  if (event.code !== 'Space' || event.repeat || event.target.closest('input, button, textarea, dialog, [contenteditable]')) return;
  event.preventDefault();
  togglePlayback();
});

function reconcileProjects(projects) {
  if (!account || !projects.length) return;
  if (busy || recording || adminView || drag || editingClip || drumPattern) {
    pendingCloudProjects = projects;
    return;
  }
  const updated = projects.find(({ id }) => id === session.activeId);
  const focused = updated ?? projects[0];
  const changed = JSON.stringify(focused) !== JSON.stringify(project);
  if (changed) {
    const key = `${scope()}:${focused.id}`;
    const history = projectHistories.get(key);
    if (history && history.snapshot !== JSON.stringify(focused)) projectHistories.delete(key);
  }
  session = { activeId: focused.id, projects };
  if (changed) {
    stopPlayback();
    project = focused;
    restoreView();
    render();
  } else {
    project = focused;
  }
  savePreference(`active.${scope()}`, session.activeId);
  if ($('projects-dialog').open) renderProjects();
}

function applyPendingProjects() {
  if (!pendingCloudProjects || !cloud || adminView || editingClip || drumPattern) return;
  // The sync store can now contain a newer edit than the deferred refresh.
  pendingCloudProjects = undefined;
  reconcileProjects(cloud.projects);
}

function openAdminProject({ owner, project: memberProject }) {
  if (account?.role !== 'admin' || recording || busy) return;
  rememberView();
  stopPlayback();
  adminView = { owner };
  project = memberProject;
  cursor = 0;
  selectedId = project.tracks[0]?.id;
  selectedClipId = undefined;
  render();
  $('timeline-scroll').scrollTo(0, 0);
}

$('close-admin-view').addEventListener('click', () => {
  if (!adminView) return;
  adminView = undefined;
  openProject(session.projects.find(({ id }) => id === session.activeId) ?? session.projects[0]);
  applyPendingProjects();
});

async function activateAccount(user, offline = false) {
  if (user?.id === account?.id && !offline && account) return;
  const change = ++accountChange;
  if (!adminView) rememberView();
  stopPlayback();
  cloud?.dispose();
  cloud = undefined;
  if (editingClip) {
    editingClip = undefined;
    pianoRoll.close();
  }
  if (drumPattern) {
    drumPattern = undefined;
    drumSequencer.close();
  }
  decodedKit.clear();
  decodedVoice.clear();
  pendingCloudProjects = undefined;
  adminView = undefined;
  account = user ?? undefined;
  if (!offline) {
    savePreference('last-account', account && { id: account.id, name: account.name, role: account.role });
  }
  if (!account) {
    session = localSession;
    project = session.projects.find(({ id }) => id === session.activeId) ?? session.projects[0];
    setSaveStatus('local');
  } else {
    const userId = account.id;
    cloud = createCloudSync({
      userId,
      onStatus: (status) => { if (change === accountChange) setSaveStatus(status); },
      onChange: (projects) => { if (change === accountChange) reconcileProjects(projects); },
      readAudio: (_projectId, id) => {
        const key = audioKey(id, userId);
        return liveRecordings.get(key) ?? loadRecording(key).catch(() => null);
      },
    });
    const projects = cloud.projects;
    const active = loadPreference(`active.${userId}`);
    project = projects.find(({ id }) => id === active) ?? projects[0] ?? makeProject();
    session = { projects: projects.length ? projects : [project], activeId: project.id };
    setSaveStatus(offline ? 'offline' : 'syncing');
  }
  restoreView();
  render();
  if (cloud && !offline) await cloud.refresh();
  if (change !== accountChange) return;
  await restoreDrafts();
}

async function importLocalProjects() {
  if (!account || !cloud || busy || recording || adminView) return;
  const existing = new Set(session.projects.map(({ id }) => id));
  const imports = localSession.projects.filter(({ id }) => !existing.has(id)).map((idea) => structuredClone(idea));
  if (!imports.length) {
    notify('Toutes vos idées locales figurent déjà dans votre compte.');
    return;
  }
  const userId = account.id;
  const store = cloud;
  busy = true;
  try {
    for (const idea of imports) {
      const audioIds = new Set(idea.tracks.flatMap(({ sampleId, clips }) => [sampleId, ...clips.map(({ recordingId }) => recordingId)]));
      for (const recordingId of audioIds) {
        if (!recordingId) continue;
        const audio = liveRecordings.get(recordingId) ?? await loadRecording(recordingId);
        if (audio) await saveRecording(audioKey(recordingId, userId), audio);
      }
      session.projects.push(idea);
      persist(idea);
    }
    openProject(imports[0]);
    notify(`${imports.length} idée${imports.length === 1 ? '' : 's'} ajoutée${imports.length === 1 ? '' : 's'} à votre compte.`);
    void store.flush();
  } finally {
    busy = false;
    applyPendingProjects();
    render();
  }
}

// Push queued writes when the page goes into the background, while the local
// outbox and microphone chunks already survive an abrupt close.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    rememberView();
    if (cloud) void cloud.flush();
  } else if (cloud) {
    void cloud.refresh();
  }
});

restoreView();
setSaveStatus('local');
render();
animateBrandIntro();
const accounts = initAccounts({
  request,
  onUser: activateAccount,
  onAdminProject: openAdminProject,
  onImportLocal: importLocalProjects,
  canSwitch: () => !recording && !busy,
});
void accounts.ready.then(async ({ connected }) => {
  if (connected) return;
  const cached = loadPreference('last-account');
  if (cached?.id && !recording && !busy) await activateAccount(cached, true);
  else await restoreDrafts();
});
