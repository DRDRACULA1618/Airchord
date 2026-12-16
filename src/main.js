import './style.css';
import { icon } from './icons.js';
import { makeDemoProject, makeProject, makeTrack, trackMeta } from './demo.js';
import { createInstrumentEngine } from './instruments.js';
import { createMidiFile, transcribeRhythm, transcribeVoice } from './transcription.js';
import { createVoiceCapture, decodeAudio } from './capture.js';
import { loadSession, saveSession, saveRecording, loadRecording, deleteRecording } from './session.js';

const $ = (id) => document.getElementById(id);
const newId = () => globalThis.crypto?.randomUUID?.() ?? `airchord-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);
const drumPitches = { clap: 39, snare: 38, kick: 36 };
const previews = { pad: 59, 'soft-lead': 71, 'hard-lead': 66, 'ride-bass': 47, '808': 35 };

const demo = makeDemoProject();
let session = loadSession({ activeId: demo.id, projects: [demo] });
if (!Array.isArray(session?.projects) || !session.projects.length) {
  session = { activeId: demo.id, projects: [demo] };
}
let project = session.projects.find(({ id }) => id === session.activeId) ?? session.projects[0];
let selectedId = project.tracks[0]?.id;
let selectedClipId;
let cursor = 0;
let playback;
let playbackRequest = 0;
let recording;
let busy = false;
let frame;
let noticeTimer;
const engine = createInstrumentEngine();
let capture;
const liveRecordings = new Map();
const voiceSources = new Set();

document.querySelectorAll('[data-icon]').forEach((el) => { el.innerHTML = icon(el.dataset.icon); });

function persist() {
  try {
    saveSession(session);
    $('save-status').innerHTML = '<i></i> Sauvegarde locale';
  } catch {
    $('save-status').innerHTML = '<i class="unsaved"></i> Sauvegarde indisponible';
    notify('Le stockage local est indisponible. Exportez votre MIDI pour conserver votre travail.', 10000);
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
const endBeat = () => Math.max(0, ...project.tracks.flatMap(({ clips }) => clips.map((clip) => clip.start + clip.length)));
const activeTracks = () => {
  const solo = project.tracks.some((track) => track.solo && !track.muted);
  return project.tracks.filter((track) => !track.muted && (!solo || track.solo));
};
const formatTime = (seconds) => {
  const whole = Math.floor(Math.max(0, seconds));
  return [Math.floor(whole / 60), whole % 60].map((value) => String(value).padStart(2, '0')).join(':');
};
const styles = (meta) => `--track-color:${meta.color};--track-tint:${meta.tint};--track-ink:${meta.ink}`;
const trackType = (track) => track.instrument === 'voice' ? 'Voix' : trackMeta[track.instrument].drum ? 'Percussion' : 'Instrument virtuel';

function clipVisual(clip, track) {
  if (clip.waveform?.length) {
    return `<span class="clip-wave">${clip.waveform.map((value) => `<i style="height:${4 + value * 22}px"></i>`).join('')}</span>`;
  }
  const pitches = clip.notes.map((note) => note.pitch);
  const low = Math.min(...pitches);
  const spread = Math.max(8, Math.max(...pitches) - low);
  return `<span class="clip-notes">${clip.notes.slice(0, 160).map((note) => {
    const top = trackMeta[track.instrument].drum ? 53 : 78 - ((note.pitch - low) / spread) * 64;
    return `<i style="left:${note.start / clip.length * 100}%;width:${note.duration / clip.length * 100}%;top:${top}%"></i>`;
  }).join('')}</span>`;
}

function renderTimeline() {
  const bars = Math.max(8, Math.ceil((endBeat() + 1) / 4), Math.floor(cursor / 4) + 1);
  $('timeline').style.setProperty('--bars', bars);
  $('timeline').dataset.beats = bars * 4;
  const rows = project.tracks.map((track, index) => {
    const meta = trackMeta[track.instrument];
    const active = track.id === selectedId;
    const rec = recording?.track.id === track.id;
    const label = escapeHtml(track.name);
    const classes = `${active ? ' is-selected' : ''}${track.muted ? ' is-muted' : ''}`;
    return `<div class="track-label${classes}" style="${styles(meta)}" data-track-label="${track.id}">
      <button type="button" class="track-select" data-select="${track.id}" aria-label="Sélectionner ${label}" aria-pressed="${active}">
        <span class="track-number">${String(index + 1).padStart(2, '0')}</span><span class="instrument-icon">${icon(meta.icon)}</span>
        <span class="track-name"><strong>${label}</strong><small>${trackType(track)}${track.solo ? ' · Solo' : ''}</small></span>
      </button>
      <button type="button" class="track-rec${rec ? ' is-recording' : ''}" aria-pressed="${rec}" aria-label="${rec ? 'Arrêter' : 'Enregistrer sur'} ${label}" title="${rec ? 'Arrêter' : 'Enregistrer sur'} ${label}" data-record="${track.id}"><span></span>REC</button>
      <button type="button" class="icon-button track-mute" data-mute="${track.id}" aria-pressed="${track.muted}" aria-label="Couper le son de ${label}" title="Couper le son">${icon(track.muted ? 'mute' : 'volume')}</button>
    </div>
    <div class="lane grid-lines${classes}" data-lane="${track.id}" style="${styles(meta)}">
      ${track.clips.map((clip) => `<button type="button" data-clip="${clip.id}" data-track="${track.id}" class="clip${clip.id === selectedClipId ? ' is-clip-selected' : ''}" style="--clip-left:${clip.start / (bars * 4) * 100}%;--clip-width:${clip.length / (bars * 4) * 100}%" title="${escapeHtml(clip.name)} · ${clip.notes.length} notes MIDI"><span class="clip-title">${escapeHtml(clip.name)}</span>${clipVisual(clip, track)}</button>`).join('')}
    </div>`;
  }).join('');
  $('timeline').innerHTML = `<div class="track-label track-heading"><span>Pistes <small>${project.tracks.length}</small></span>
      <button type="button" class="icon-button add-button" id="add-track" title="Ajouter une piste" aria-label="Ajouter une piste">${icon('plus')}</button>
    </div>
    <div class="ruler grid-lines" id="ruler" aria-label="Mesures">${Array.from({ length: bars }, (_, index) => `<button type="button" data-bar="${index}" aria-label="Aller à la mesure ${index + 1}">${index + 1}</button>`).join('')}</div>
    ${rows || `<div class="track-label empty-label"></div><div class="lane grid-lines empty-lane"><button type="button" class="button" data-add>${icon('plus')} Ajouter votre première piste</button></div>`}
    <div class="playhead-area" aria-hidden="true"><div id="playhead" class="playhead"></div></div>`;
  updatePosition();
}

function renderInspector() {
  const track = selectedTrack();
  if (!track) {
    $('inspector').innerHTML = `<span class="inspector-empty">${icon('mic')} Ajoutez une piste pour enregistrer votre première idée.</span>`;
    return;
  }
  const meta = trackMeta[track.instrument];
  const clip = track.clips.find(({ id }) => id === selectedClipId);
  const voice = track.instrument === 'voice';
  $('inspector').innerHTML = `<div class="inspector-track" style="${styles(meta)}">
      <span class="instrument-icon">${icon(meta.icon)}</span><div><strong>${escapeHtml(track.name)}</strong><small>${clip ? `${escapeHtml(clip.name)} · ${clip.notes.length} note${clip.notes.length === 1 ? '' : 's'} MIDI` : 'Piste sélectionnée'}</small></div>
    </div>
    <div class="inspector-controls">
      <label class="glide-control"><input id="glide" type="checkbox" role="switch" ${track.glide ? 'checked' : ''}><span class="switch" aria-hidden="true"></span><span>Portamento</span></label>
      ${track.glide && !meta.drum ? `<label class="glide-time" title="Durée du portamento"><input id="glide-time" aria-label="Durée du portamento" type="range" min="0.02" max="0.5" step="0.01" value="${track.glideTime}"><output for="glide-time">${Math.round(track.glideTime * 1000)} ms</output></label>` : ''}
      <button type="button" class="button small-button" data-solo aria-pressed="${track.solo}">Solo</button>
      <button type="button" class="button small-button" data-preview>${icon(clip?.recordingId ? 'play' : 'volume')} <span>${clip?.recordingId ? 'Prise voix' : voice ? 'Écouter le MIDI' : 'Écouter'}</span></button>
    </div>
    <div class="inspector-actions">
      ${clip?.recordingId ? `<button type="button" class="icon-button" data-download-audio aria-label="Télécharger la prise originale" title="Télécharger la prise originale">${icon('download')}</button>` : ''}
      ${clip ? `<button type="button" class="icon-button" data-delete-clip aria-label="Supprimer le clip" title="Supprimer le clip">${icon('trash')}</button>` : ''}
      <button type="button" class="button import-button" data-import>${icon('upload')} <span>Importer un audio</span></button>
    </div>`;
}

function render() {
  $('project-name').textContent = project.name;
  $('bpm').value = project.bpm;
  $('transpose').value = project.transpose;
  $('record').classList.toggle('is-recording', Boolean(recording && !busy));
  $('record').innerHTML = recording && !busy ? `${icon('square')}<span>Terminer la prise</span>` : `${icon('mic')}<span>${busy ? 'Traitement…' : 'Enregistrer'}</span>`;
  $('record').disabled = busy;
  $('record').setAttribute('aria-label', busy ? 'Traitement de la prise' : recording ? 'Terminer la prise' : 'Enregistrer sur la piste sélectionnée');
  $('record-strip').hidden = !recording || busy;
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

function transportButton() {
  $('play').replaceChildren();
  $('play').insertAdjacentHTML('afterbegin', icon(playback ? 'pause' : 'play'));
  $('play').setAttribute('aria-label', playback ? 'Mettre en pause' : 'Lire');
}

function stopPlayback(reset = false) {
  playbackRequest += 1;
  playback = undefined;
  engine.stop();
  for (const source of voiceSources) {
    try { source.stop(); } catch { /* already stopped */ }
  }
  voiceSources.clear();
  if (reset) cursor = 0;
  transportButton();
  updatePosition();
}

function noteTracks(tracks) {
  const beat = secondsPerBeat();
  return tracks.map((track) => {
    const shift = trackMeta[track.instrument].drum ? 0 : project.transpose + track.transpose;
    return {
      ...track,
      instrument: track.instrument === 'voice' ? 'soft-lead' : track.instrument,
      name: track.name,
      notes: track.clips.flatMap((clip) => clip.notes.map((note) => ({
        ...note,
        pitch: clamp(note.pitch + shift, 0, 127),
        start: (clip.start + note.start) * beat,
        duration: note.duration * beat,
        bends: note.bends?.map((bend) => ({ ...bend, time: bend.time * beat })) ?? [],
      }))),
    };
  });
}

function getRecording(clip) {
  return liveRecordings.get(clip.recordingId) ?? loadRecording(clip.recordingId);
}

async function getVoiceAudio(clip, context) {
  const blob = await getRecording(clip);
  return blob ? decodeAudio(blob, context) : undefined;
}

function startVoice(context, buffer, when, offset = 0, rate = 1) {
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.playbackRate.value = rate;
  source.connect(context.destination);
  source.addEventListener('ended', () => {
    voiceSources.delete(source);
    source.disconnect();
  });
  voiceSources.add(source);
  source.start(when, Math.min(offset, buffer.duration));
}

async function togglePlayback() {
  if (recording || busy) return;
  if (playback) {
    stopPlayback();
    return;
  }

  const tracks = activeTracks();
  if (!tracks.some((track) => track.clips.length)) {
    notify('Enregistrez ou importez une prise pour lancer la lecture.');
    return;
  }

  const end = endBeat();
  if (cursor >= end) cursor = 0;
  const request = ++playbackRequest;
  try {
    const context = engine.getContext();
    await engine.resume();
    const offset = cursor * secondsPerBeat();
    const voiceClips = await Promise.all(tracks.flatMap((track) => track.clips
      .filter((clip) => clip.recordingId && (track.instrument === 'voice' || !clip.notes.length) && (clip.start + clip.length) * secondsPerBeat() > offset)
      .map(async (clip) => {
        try { return { clip, buffer: await getVoiceAudio(clip, context) }; } catch { return { clip }; }
      })));
    if (request !== playbackRequest) return;

    const voiceIds = new Set(voiceClips.filter(({ buffer }) => buffer).map(({ clip }) => clip.id));
    const synthTracks = noteTracks(tracks.map((track) => ({
      ...track, clips: track.clips.filter((clip) => !voiceIds.has(clip.id)),
    })));
    const timing = await engine.play(synthTracks, { offset, duration: end * secondsPerBeat() - offset });
    if (request !== playbackRequest) return;
    if (!timing) return;

    for (const { clip, buffer } of voiceClips) {
      if (!buffer) continue;
      const start = clip.start * secondsPerBeat();
      const rate = project.bpm / (clip.recordedBpm || project.bpm);
      startVoice(context, buffer, timing.startTime + Math.max(0, start - offset), Math.max(0, offset - start) * rate, rate);
    }
    playback = { context, startTime: timing.startTime, offset, end };
    transportButton();
    animate();
  } catch (error) {
    stopPlayback();
    notify(error.message || 'La lecture a échoué.');
  }
}

function animate() {
  cancelAnimationFrame(frame);
  if (playback) {
    const { context, startTime, offset, end } = playback;
    cursor = (offset + Math.max(0, context.currentTime - startTime)) / secondsPerBeat();
    if (cursor >= end) {
      cursor = end;
      stopPlayback();
    }
    updatePosition();
  }
  if (recording?.since && !busy) {
    if (!capture.recording) {
      void recordTrack(recording.track.id);
      return;
    }
    const elapsed = (performance.now() - recording.since) / 1000;
    $('record-time').textContent = formatTime(elapsed);
    cursor = recording.start + elapsed / secondsPerBeat();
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

function audioEnvelope(buffer, size = 56) {
  const data = buffer.getChannelData(0);
  const envelope = Array.from({ length: size }, (_, index) => {
    const from = Math.floor(index * data.length / size);
    const to = Math.floor((index + 1) * data.length / size);
    let peak = 0;
    for (let sample = from; sample < to; sample += 4) peak = Math.max(peak, Math.abs(data[sample]));
    return peak;
  });
  const peak = Math.max(0.01, ...envelope);
  return envelope.map((value) => Math.round(value / peak * 100) / 100);
}

async function addAudio(track, blob, start, name, fallbackDuration = 0.5) {
  const beat = secondsPerBeat();
  const clip = { id: newId(), start, length: Math.max(0.25, fallbackDuration / beat), name, notes: [] };
  clip.recordingId = clip.id;
  clip.recordedBpm = project.bpm;
  let savedAudio = true;
  try {
    await saveRecording(clip.id, blob);
  } catch {
    liveRecordings.set(clip.id, blob);
    savedAudio = false;
  }
  let converted = true;
  try {
    const buffer = await decodeAudio(blob, engine.getContext());
    clip.length = Math.max(0.25, buffer.duration / beat);
    const detected = drumPitches[track.instrument]
      ? transcribeRhythm(buffer, drumPitches[track.instrument])
      : transcribeVoice(buffer);
    clip.notes = detected.map((note) => ({
      ...note,
      start: note.start / beat,
      duration: note.duration / beat,
      bends: note.bends?.map((bend) => ({ ...bend, time: bend.time / beat })) ?? [],
    }));
    if (track.instrument === 'voice' || !clip.notes.length) clip.waveform = audioEnvelope(buffer);
  } catch {
    converted = false;
  }
  track.clips.push(clip);
  selectedClipId = clip.id;
  persist();
  const { notes } = clip;
  if (!savedAudio) notify('Stockage audio local indisponible. Téléchargez la prise pour la conserver.', 9000);
  else if (!converted) notify('La prise originale est conservée. Le navigateur n’a pas pu la convertir.', 8500);
  else if (!notes.length) notify('Prise audio conservée. Aucune note claire détectée.', 6500);
  else notify(`${notes.length} note${notes.length === 1 ? '' : 's'} MIDI · ${track.name}`);
}

async function recordTrack(id) {
  if (busy) return;
  if (recording) {
    const take = recording;
    busy = true;
    render();
    try {
      const blob = await capture.stop();
      if (!blob.size) throw new Error('La prise est vide. Réessayez.');
      await addAudio(take.track, blob, take.start, `Prise ${take.track.clips.length + 1}`, (performance.now() - take.since) / 1000);
    } catch (error) {
      notify(error.message || 'Impossible de convertir la prise.', 8500);
    } finally {
      recording = undefined;
      cursor = take.start;
      busy = false;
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
  busy = true;
  render();
  try {
    capture ??= createVoiceCapture({ audioContext: engine.getContext() });
    await capture.start();
    recording = { track, start, since: performance.now() };
    $('record-label').textContent = track.name;
    $('record-time').textContent = '00:00';
  } catch (error) {
    notify(error.name === 'NotAllowedError'
      ? 'Autorisez le micro dans votre navigateur ou utilisez « Importer un audio ».'
      : error.message || 'Micro indisponible. Essayez d’importer un audio.', 8500);
  } finally {
    busy = false;
    render();
    if (recording) animate();
  }
}

async function previewSelected() {
  const track = selectedTrack();
  if (!track || recording || busy) return;
  const clip = track.clips.find(({ id }) => id === selectedClipId);
  try {
    if (clip?.recordingId) {
      const context = engine.getContext();
      await engine.resume();
      const buffer = await getVoiceAudio(clip, context);
      if (buffer) {
        startVoice(context, buffer, context.currentTime);
        return;
      }
    }
    if (clip?.notes.length) {
      stopPlayback();
      const [previewTrack] = noteTracks([{ ...track, muted: false, clips: [{ ...clip, start: 0 }] }]);
      await engine.play([previewTrack], { duration: clip.length * secondsPerBeat() });
      return;
    }
    const pitch = drumPitches[track.instrument] ?? previews[track.instrument] ?? 60;
    await engine.preview(track.instrument === 'voice' ? 'soft-lead' : track.instrument,
      clamp(pitch + (trackMeta[track.instrument].drum ? 0 : project.transpose + track.transpose), 0, 127),
      { trackId: track.id, glide: track.glide, glideTime: track.glideTime });
  } catch (error) {
    notify(error.message || 'Aperçu audio indisponible.');
  }
}

function select(trackId, clipId) {
  selectedId = trackId;
  selectedClipId = clipId;
  renderTimeline();
  renderInspector();
}

function seek(beat) {
  if (recording || busy) return;
  stopPlayback();
  cursor = Math.max(0, beat);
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
  selectedId = idea.tracks[0]?.id;
  selectedClipId = undefined;
  $('projects-dialog').close();
  persist();
  render();
  $('timeline-scroll').scrollTo(0, 0);
}

function applySetting(key, value) {
  if (recording || busy) {
    $(key).value = project[key];
    return;
  }
  const min = Number($(key).min);
  const max = Number($(key).max);
  project[key] = Number.isFinite(value) ? clamp(Math.round(value), min, max) : project[key];
  stopPlayback();
  persist();
  render();
}

function exportMidi() {
  const tracks = noteTracks(project.tracks).map((track, index) => ({
    ...track, instrument: project.tracks[index].instrument,
  }));
  if (!tracks.some(({ notes }) => notes.length)) {
    notify('Aucune note MIDI à exporter. Enregistrez ou importez une prise.');
    return;
  }
  const midi = createMidiFile(tracks, { tempo: project.bpm });
  downloadFile(new Blob([midi], { type: 'audio/midi' }), `${project.name.trim() || 'Airchord'}.mid`);
  notify('Fichier MIDI exporté.');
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

$('play').addEventListener('click', togglePlayback);
$('stop').addEventListener('click', () => {
  if (!recording && !busy) stopPlayback(true);
});
$('record').addEventListener('click', () => recordTrack(selectedId));
$('export').addEventListener('click', exportMidi);
$('open-projects').addEventListener('click', () => {
  if (recording || busy) return;
  renderProjects();
  $('projects-dialog').showModal();
});
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
}

$('instrument-options').innerHTML = Object.entries(trackMeta).map(([id, meta]) => `<button type="button" class="instrument-option" data-instrument="${id}" style="${styles(meta)}">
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
});

document.querySelector('.transport-settings').addEventListener('click', (event) => {
  const button = event.target.closest('[data-step]');
  if (button) applySetting(button.dataset.step, project[button.dataset.step] + Number(button.dataset.delta));
});
for (const key of ['bpm', 'transpose']) {
  $(key).addEventListener('change', (event) => applySetting(key, event.target.valueAsNumber));
  $(key).addEventListener('keydown', (event) => {
    if (event.key === 'Enter') event.target.blur();
  });
}

let drag;
let movedClip = false;
$('timeline').addEventListener('pointerdown', (event) => {
  const button = event.target.closest('[data-clip]');
  if (!button || event.button !== 0 || event.pointerType !== 'mouse' || recording || busy || playback) return;
  const track = project.tracks.find(({ id }) => id === button.dataset.track);
  const clip = track.clips.find(({ id }) => id === button.dataset.clip);
  drag = { button, clip, x: event.clientX, start: clip.start, track, width: button.parentElement.clientWidth };
});
window.addEventListener('pointermove', (event) => {
  if (!drag) return;
  const distance = event.clientX - drag.x;
  if (!movedClip && Math.abs(distance) < 4) return;
  movedClip = true;
  const beats = Number($('timeline').dataset.beats);
  const next = Math.round((drag.start + distance / drag.width * beats) * 4) / 4;
  drag.clip.start = clamp(next, 0, Math.max(0, Math.floor((beats - drag.clip.length) * 4) / 4));
  drag.button.style.setProperty('--clip-left', `${drag.clip.start / beats * 100}%`);
});
window.addEventListener('pointerup', () => {
  if (drag && movedClip) {
    cursor = drag.clip.start;
    persist();
    select(drag.track.id, drag.clip.id);
    setTimeout(() => { movedClip = false; }, 0);
  }
  drag = undefined;
});
window.addEventListener('pointercancel', () => {
  if (drag && movedClip) {
    drag.clip.start = drag.start;
    renderTimeline();
  }
  drag = undefined;
  movedClip = false;
});

$('timeline').addEventListener('click', (event) => {
  const target = event.target;
  if (target.closest('#add-track, [data-add]')) {
    if (!recording && !busy) $('add-dialog').showModal();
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
  if (mute) {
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
    select(track.id, item.id);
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

$('inspector').addEventListener('change', (event) => {
  if (recording || busy) return;
  const track = selectedTrack();
  if (!track) return;
  if (event.target.id === 'glide') {
    track.glide = event.target.checked;
    stopPlayback();
    persist();
    renderInspector();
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
  if (event.target.closest('[data-preview]')) previewSelected();
  if (event.target.closest('[data-import]')) $('audio-file').click();
  if (event.target.closest('[data-download-audio]')) void downloadRecording(track);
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
    if (clip.recordingId) {
      liveRecordings.delete(clip.recordingId);
      deleteRecording(clip.recordingId).catch(() => {});
    }
    selectedClipId = undefined;
    persist();
    render();
  }
});

$('audio-file').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  const track = selectedTrack();
  if (!file || !track || busy || recording) return;
  stopPlayback();
  busy = true;
  render();
  try {
    await addAudio(track, file, Math.round(cursor * 4) / 4, file.name.replace(/\.[^.]+$/, '').slice(0, 60));
  } catch (error) {
    notify(error.message || 'Ce fichier audio n’a pas pu être importé.', 8500);
  } finally {
    busy = false;
    render();
  }
});

document.addEventListener('keydown', (event) => {
  if (event.code !== 'Space' || event.repeat || event.target.closest('input, button, textarea, dialog, [contenteditable]')) return;
  event.preventDefault();
  togglePlayback();
});

render();
