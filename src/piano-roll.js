import { QUANTIZE_DIVISIONS } from './arrangement.js';
import { applyTimingExpression, autoVelocities, suggestSwing } from './expression.js';
import { icon } from './icons.js';
import './piano-roll.css';

const beatWidth = 96;
const rowHeight = 24;
const maxPitch = 127;
const epsilon = 1e-7;
const swingDivisions = [8, 16, 32];
const swingSettingsIcon = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M4 6h8m4 0h4M4 12h3m4 0h9M4 18h10m4 0h2M12 4v4m-5 2v4m7 2v4"/></svg>';
const noteNames = ['Do', 'Do♯', 'Ré', 'Ré♯', 'Mi', 'Fa', 'Fa♯', 'Sol', 'Sol♯', 'La', 'La♯', 'Si'];
const tools = [
  ['draw', 'Crayon', 'Touchez la grille pour ajouter une note.'],
  ['select', 'Sélection', 'Déplacez les notes ou étirez leur bord droit.'],
  ['split', 'Scinder', 'Touchez une note pour la scinder sur la grille.'],
];

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const pitchName = (pitch) => `${noteNames[pitch % 12]}${Math.floor(pitch / 12) - 1}`;
const pitchTop = (pitch) => (maxPitch - pitch) * rowHeight;
const copyNote = (note) => ({ ...note, ...(note.bends ? { bends: note.bends.map((bend) => ({ ...bend })) } : {}) });
const copyExpression = (expression) => ({
  ...(expression?.swing ? { swing: { ...expression.swing } } : {}),
  ...(expression?.strum ? { strum: { ...expression.strum } } : {}),
});

function bendOffset(bend, pitch) {
  return bend.semitones ?? bend.pitch - pitch;
}

function bendAt(bends, pitch, time) {
  let previous = { time: 0, semitones: 0 };
  for (const next of bends) {
    if (next.time > time) {
      const before = bendOffset(previous, pitch);
      return before + (bendOffset(next, pitch) - before) * (time - previous.time) / (next.time - previous.time);
    }
    previous = next;
  }
  return bendOffset(previous, pitch);
}

function trimNote(note, duration) {
  if (!note.bends?.length || duration >= note.duration) return { ...note, duration };
  const sorted = [...note.bends].sort((a, b) => a.time - b.time);
  const bends = sorted.filter((bend) => bend.time < duration - epsilon);
  bends.push({ time: duration, semitones: bendAt(sorted, note.pitch, duration) });
  return { ...note, duration, bends };
}

function splitNote(note, time) {
  const duration = time - note.start;
  const tail = { ...note, start: time, duration: note.duration - duration };
  if (note.bends?.length) {
    const sorted = [...note.bends].sort((a, b) => a.time - b.time);
    tail.bends = [{ time: 0, semitones: bendAt(sorted, note.pitch, duration) },
      ...sorted.filter((bend) => bend.time > duration + epsilon).map((bend) => ({ ...bend, time: bend.time - duration }))];
  }
  return [trimNote(note, duration), tail];
}

function moveNote(note, time, pitches) {
  if (!time && !pitches) return note;
  const moved = { ...note, start: note.start + time, pitch: note.pitch + pitches };
  if (pitches && note.bends?.some((bend) => bend.semitones == null)) {
    moved.bends = note.bends.map((bend) => ({ time: bend.time, semitones: bendOffset(bend, note.pitch) }));
  }
  return moved;
}

export function initPianoRoll({
  onChange, onPreview, onClose, onPlay, onStop, onNavigate, onTrackControl,
  onTempo, onQuantize, onMetronome, getPlaybackPosition, getHistory, onHistory,
} = {}) {
  const dialog = document.createElement('dialog');
  dialog.className = 'studio-dialog piano-roll-dialog';
  dialog.setAttribute('aria-labelledby', 'piano-roll-title');
  dialog.innerHTML = `<header class="dialog-head">
    <div><h2 id="piano-roll-title">Piano roll</h2><p data-roll-title></p></div>
    <button type="button" class="icon-button" data-roll-close aria-label="Fermer le piano roll">${icon('x')}</button>
  </header>
  <div class="piano-roll-toolbar">
    <div class="piano-roll-tools" role="group" aria-label="Outil du piano roll">
      ${tools.map(([key, name]) => `<button type="button" class="button" data-roll-tool="${key}" aria-pressed="false">${name}</button>`).join('')}
      <button type="button" class="button" data-roll-multiple aria-label="Sélection multiple" aria-pressed="false" title="Sélection additive (Maj)"><span>Multi-sélection</span></button>
      <button type="button" class="button" data-roll-select-all aria-label="Sélectionner toutes les notes" title="Sélectionner toutes les notes (Ctrl ou Cmd + A)"><span>Tout sélectionner</span></button>
    </div>
    <div class="piano-roll-actions" role="group" aria-label="Actions sur les notes">
      <label>Grille <select data-roll-division aria-label="Grille du piano roll">${QUANTIZE_DIVISIONS.map((division) => `<option value="${division}">1/${division}</option>`).join('')}</select></label>
      <button type="button" class="button" data-roll-align>Aligner les débuts</button>
      <button type="button" class="button" data-roll-delete>${icon('trash')} Supprimer</button>
      <button type="button" class="button" data-roll-undo>Annuler</button>
      <button type="button" class="button" data-roll-redo>Rétablir</button>
    </div>
    <div class="piano-roll-transport" role="group" aria-label="Lecture et navigation">
      <button type="button" class="icon-button" data-roll-prev aria-label="Clip précédent" title="Clip précédent">${icon('chevron-down')}</button>
      <button type="button" class="button" data-roll-play="solo" aria-label="Écouter le clip seul" aria-pressed="false">${icon('play')} Solo</button>
      <button type="button" class="button" data-roll-play="ensemble" aria-label="Écouter le clip dans le projet" aria-pressed="false">${icon('play')} Ensemble</button>
      <button type="button" class="icon-button" data-roll-next aria-label="Clip suivant" title="Clip suivant">${icon('chevron-down')}</button>
    </div>
  </div>
  <div class="piano-roll-track-settings" role="group" aria-label="Réglages de la piste">
    <label>BPM <input type="number" min="30" max="300" inputmode="numeric" data-roll-bpm aria-label="Tempo en BPM"></label>
    <button type="button" class="button" data-roll-track="glide">Glide</button>
    <button type="button" class="button" data-roll-track="autoGlide">Auto Glide</button>
    <button type="button" class="button" data-roll-track="perfectTune">Perfect Tune</button>
    <button type="button" class="button" data-roll-track="solo">Solo piste</button>
    <button type="button" class="button" data-roll-metronome>Métronome</button>
    <button type="button" class="button" data-roll-quantize>Quantifier</button>
    <button type="button" class="button" data-roll-clear-quantize>Retirer la quantisation</button>
  </div>
  <div class="piano-roll-expression">
    <div class="piano-roll-expression-buttons" role="group" aria-label="Expression MIDI">
      <button type="button" class="button" data-roll-auto-velocity>Auto Velocity</button>
      <button type="button" class="button" data-roll-expression="velocity" aria-controls="piano-roll-expression-settings" aria-expanded="false">Vélocité</button>
      <button type="button" class="button" data-roll-expression="strum" aria-controls="piano-roll-expression-settings" aria-expanded="false">Auto Strum</button>
      <button type="button" class="button" data-roll-expression="swing" aria-controls="piano-roll-expression-settings" aria-expanded="false">${swingSettingsIcon} Swing</button>
      <button type="button" class="button" data-roll-auto-swing>Auto Swing</button>
    </div>
    <div class="piano-roll-expression-panel" id="piano-roll-expression-settings" hidden>
      <div class="piano-roll-expression-settings" data-expression-panel="velocity" hidden>
        <label for="piano-roll-velocity">Vélocité des notes sélectionnées <output data-expression-value="velocity" for="piano-roll-velocity"></output></label>
        <input type="range" id="piano-roll-velocity" data-expression-range="velocity" min="1" max="127" step="1">
        <div class="piano-roll-velocity-curve" role="img" aria-label="Aperçu des vélocités, en ordre chronologique"></div>
      </div>
      <div class="piano-roll-expression-settings" data-expression-panel="strum" hidden>
        <label for="piano-roll-strum">Délai entre les notes <output data-expression-value="strum" for="piano-roll-strum"></output></label>
        <input type="range" id="piano-roll-strum" data-expression-range="strum" min="0" max="100" step="1">
        <label>Direction <select data-expression-direction><option value="up">Du grave à l’aigu</option><option value="down">De l’aigu au grave</option></select></label>
      </div>
      <div class="piano-roll-expression-settings" data-expression-panel="swing" hidden>
        <label for="piano-roll-swing">Swing <output data-expression-value="swing" for="piano-roll-swing"></output></label>
        <input type="range" id="piano-roll-swing" data-expression-range="swing" min="50" max="75" step="1">
        <label>Subdivision <select data-expression-division>${swingDivisions.map((value) => `<option value="${value}">1/${value}</option>`).join('')}</select></label>
      </div>
      <button type="button" class="button" data-roll-clear-expression>Réinitialiser</button>
    </div>
  </div>
  <div class="piano-roll-scroll">
    <div class="piano-roll-surface">
      <div class="piano-roll-corner">Notes</div>
      <div class="piano-roll-ruler" aria-hidden="true"></div>
      <div class="piano-roll-keys" role="group" aria-label="Clavier de préécoute"></div>
      <div class="piano-roll-grid" role="listbox" aria-label="Notes du clip MIDI" aria-multiselectable="true" tabindex="0">
        <div class="piano-roll-pitch-bands" aria-hidden="true"></div>
        <span class="piano-roll-playhead" aria-hidden="true"></span>
        <span class="piano-roll-cursor" aria-hidden="true" hidden></span>
      </div>
    </div>
  </div>
  <p class="piano-roll-readout" aria-live="polite"></p>`;
  document.body.append(dialog);

  const select = (selector) => dialog.querySelector(selector);
  const surface = select('.piano-roll-surface');
  const scroller = select('.piano-roll-scroll');
  const canvas = select('.piano-roll-grid');
  const ruler = select('.piano-roll-ruler');
  const cursor = select('.piano-roll-cursor');
  const playhead = select('.piano-roll-playhead');
  const trackControls = [...dialog.querySelectorAll('[data-roll-track]')];
  const bpmControl = select('[data-roll-bpm]');
  const metronomeControl = select('[data-roll-metronome]');
  const quantizeControl = select('[data-roll-quantize]');
  const clearQuantizeControl = select('[data-roll-clear-quantize]');
  const keys = select('.piano-roll-keys');
  const pitchBands = select('.piano-roll-pitch-bands');
  const toolButtons = [...dialog.querySelectorAll('[data-roll-tool]')];
  const multiple = select('[data-roll-multiple]');
  const selectAllControl = select('[data-roll-select-all]');
  const division = select('[data-roll-division]');
  const align = select('[data-roll-align]');
  const remove = select('[data-roll-delete]');
  const undoButton = select('[data-roll-undo]');
  const redoButton = select('[data-roll-redo]');
  const playButtons = [...dialog.querySelectorAll('[data-roll-play]')];
  const previousButton = select('[data-roll-prev]');
  const nextButton = select('[data-roll-next]');
  for (const button of playButtons) button.hidden = !onPlay;
  previousButton.hidden = nextButton.hidden = !onNavigate;
  select('.piano-roll-transport').hidden = !(onPlay || onNavigate);
  const readout = select('.piano-roll-readout');
  const expressionPanel = select('.piano-roll-expression-panel');
  const expressionButtons = [...dialog.querySelectorAll('[data-roll-expression]')];
  const expressionSettings = [...dialog.querySelectorAll('[data-expression-panel]')];
  const autoVelocity = select('[data-roll-auto-velocity]');
  const autoSwing = select('[data-roll-auto-swing]');
  const clearExpression = select('[data-roll-clear-expression]');
  const swingDivision = select('[data-expression-division]');
  const strumDirection = select('[data-expression-direction]');
  const velocityCurve = select('.piano-roll-velocity-curve');
  const expressionRanges = new Map([...dialog.querySelectorAll('[data-expression-range]')]
    .map((range) => [range.dataset.expressionRange, range]));
  const drawn = new Map();
  const displayed = new Map();
  const keysByPitch = new Map();
  const gridHeight = (maxPitch + 1) * rowHeight;
  let state;
  let gesture;
  let preview;
  let nextId = 0;
  let keyboardKey = 60;

  canvas.style.height = `${gridHeight}px`;
  surface.style.setProperty('--roll-row-height', `${rowHeight}px`);
  surface.style.setProperty('--roll-beat-width', `${beatWidth}px`);
  for (let pitch = maxPitch; pitch >= 0; pitch -= 1) {
    const name = pitchName(pitch);
    const black = name.includes('♯');
    const key = document.createElement('button');
    key.type = 'button';
    key.className = `piano-roll-key${black ? ' is-black' : ''}`;
    key.dataset.rollPitch = pitch;
    key.tabIndex = pitch === keyboardKey ? 0 : -1;
    key.textContent = name;
    keysByPitch.set(pitch, key);
    keys.append(key);
    if (black) {
      const band = document.createElement('span');
      band.className = 'piano-roll-pitch-band';
      band.style.top = `${pitchTop(pitch)}px`;
      pitchBands.append(band);
    }
  }

  function snap(time, round = Math.round) {
    const step = 4 / state.grid;
    return round((state.start + time) / step + epsilon) * step - state.start;
  }

  function latestStart() {
    return Math.max(0, snap(state.length - epsilon, Math.floor));
  }

  function updateRuler() {
    const width = state.length * beatWidth;
    const step = 4 / state.grid;
    const offset = (unit) => ((-state.start % unit + unit) % unit) * beatWidth;
    surface.style.setProperty('--roll-grid-width', `${width}px`);
    surface.style.setProperty('--roll-step-width', `${step * beatWidth}px`);
    surface.style.setProperty('--roll-grid-offset', `${offset(step)}px`);
    surface.style.setProperty('--roll-beat-offset', `${offset(1)}px`);
    surface.style.setProperty('--roll-bar-offset', `${offset(4)}px`);
    canvas.style.width = `${width}px`;
    const fragment = document.createDocumentFragment();
    const interval = state.length > 128 ? Math.ceil(state.length / 512) * 4 : 1;
    for (let beat = Math.ceil(state.start / interval) * interval; beat < state.start + state.length; beat += interval) {
      const tick = document.createElement('span');
      tick.className = `piano-roll-tick${beat % 4 === 0 ? ' is-bar' : ''}`;
      tick.style.left = `${(beat - state.start) / state.length * 100}%`;
      tick.textContent = `${Math.floor(beat / 4) + 1}${beat % 4 ? `.${beat % 4 + 1}` : ''}`;
      fragment.append(tick);
    }
    ruler.replaceChildren(fragment);
  }

  function updateStatus(text) {
    const count = state.selected.size;
    canvas.classList.toggle('has-multiple-selection', count > 1);
    const instruction = state.readOnly ? 'Lecture seule.' : tools.find(([key]) => key === state.tool)[2];
    readout.textContent = text || (count ? `${count} note${count === 1 ? '' : 's'} sélectionnée${count === 1 ? '' : 's'}. ${instruction}` : instruction);
    align.disabled = state.readOnly || count < 2;
    remove.disabled = state.readOnly || count === 0;
    selectAllControl.disabled = state.readOnly || !state.entries.length;
    const history = getHistory?.();
    undoButton.disabled = state.readOnly || !(history ? history.undo : state.history.length);
    redoButton.disabled = state.readOnly || !(history ? history.redo : state.redo.length);
    updatePreview();
    updateExpression();
  }

  function updateTrackControls() {
    bpmControl.value = String(state.bpm);
    bpmControl.disabled = state.readOnly;
    for (const button of trackControls) {
      button.disabled = state.readOnly;
      button.setAttribute('aria-pressed', String(Boolean(state.trackOptions[button.dataset.rollTrack])));
    }
    metronomeControl.setAttribute('aria-pressed', String(state.metronome));
    quantizeControl.disabled = state.readOnly || !state.entries.length;
    clearQuantizeControl.disabled = state.readOnly || !state.quantized;
  }

  function updateTool() {
    updateTrackControls();
    for (const button of toolButtons) {
      const tool = button.dataset.rollTool;
      button.disabled = state.readOnly;
      button.setAttribute('aria-pressed', `${state.tool === tool && !state.readOnly}`);
      canvas.classList.toggle(`is-${tool}`, state.tool === tool && !state.readOnly);
      dialog.classList.toggle(`is-${tool}`, state.tool === tool && !state.readOnly);
    }
    dialog.classList.toggle('is-readonly', state.readOnly);
    multiple.disabled = state.readOnly;
    multiple.setAttribute('aria-pressed', String(state.multiple));
    division.disabled = state.readOnly;
    division.value = String(state.grid);
    updateStatus();
  }

  function swingSettings() {
    return state.expression.swing ?? { amount: 50, division: Math.max(8, state.grid) };
  }

  function strumSettings() {
    return state.expression.strum ?? { delayMs: 0, direction: 'up' };
  }

  function selectedEntries() {
    return state.entries.filter(({ id }) => state.selected.has(id));
  }

  function showRangeValue(name, value) {
    const unit = { swing: ' %', strum: ' ms', velocity: '' }[name];
    select(`[data-expression-value="${name}"]`).value = `${value}${unit}`;
    expressionRanges.get(name).setAttribute('aria-valuetext', `${value}${unit}`);
  }

  function showVelocityCurve() {
    const ordered = [...state.entries].sort((a, b) => a.note.start - b.note.start || a.note.pitch - b.note.pitch);
    const every = Math.max(1, Math.ceil(ordered.length / 96));
    const bars = document.createDocumentFragment();
    for (let index = 0; index < ordered.length; index += every) {
      const { id, note } = ordered[index];
      const bar = document.createElement('span');
      bar.classList.toggle('is-selected', state.selected.has(id));
      bar.style.height = `${(note.velocity ?? 100) / 127 * 100}%`;
      bars.append(bar);
    }
    velocityCurve.replaceChildren(bars);
  }

  function updateExpression() {
    const swing = swingSettings();
    const strum = strumSettings();
    const active = state.expressionPanel;
    expressionPanel.hidden = !active;
    for (const panel of expressionSettings) panel.hidden = panel.dataset.expressionPanel !== active;
    for (const button of expressionButtons) {
      const kind = button.dataset.rollExpression;
      button.setAttribute('aria-expanded', String(kind === active));
      button.disabled = state.readOnly || (kind === 'velocity' && !state.entries.length);
      button.classList.toggle('is-applied', kind === 'swing' ? swing.amount > 50 : kind === 'strum' && strum.delayMs > 0);
    }
    autoVelocity.disabled = autoSwing.disabled = state.readOnly || !state.entries.length;
    clearExpression.hidden = active === 'velocity';
    clearExpression.disabled = state.readOnly || !Object.hasOwn(state.expression, active);
    if (active === 'swing') {
      expressionRanges.get('swing').value = swing.amount;
      swingDivision.value = swing.division;
      showRangeValue('swing', swing.amount);
    } else if (active === 'strum') {
      expressionRanges.get('strum').value = strum.delayMs;
      strumDirection.value = strum.direction;
      showRangeValue('strum', strum.delayMs);
    } else if (active === 'velocity') {
      const notes = selectedEntries();
      const average = notes.length ? Math.round(notes.reduce((total, { note }) => total + (note.velocity ?? 100), 0) / notes.length) : 100;
      const range = expressionRanges.get('velocity');
      range.disabled = !notes.length || state.readOnly;
      range.value = average;
      showRangeValue('velocity', notes.length ? average : '—');
      showVelocityCurve();
    }
  }

  function setExpression(kind, settings) {
    if (state.readOnly || gesture || JSON.stringify(state.expression[kind]) === JSON.stringify(settings)) return false;
    const previous = snapshot();
    state.expression = { ...state.expression };
    if (settings) state.expression[kind] = settings;
    else delete state.expression[kind];
    emit(previous);
    return true;
  }

  function changeVelocities(value) {
    if (state.readOnly || gesture) return false;
    const original = state.entries.map(({ note }) => note);
    const automatic = value === undefined ? autoVelocities(original, { start: state.start }) : undefined;
    const previous = snapshot();
    let changed = false;
    state.entries = state.entries.map((entry, index) => {
      if (state.selected.size && !state.selected.has(entry.id)) return entry;
      if (!state.selected.size && value !== undefined) return entry;
      const velocity = value ?? automatic[index].velocity;
      if (entry.note.velocity === velocity) return entry;
      changed = true;
      return { ...entry, note: { ...entry.note, velocity } };
    });
    if (changed) emit(previous);
    return changed;
  }

  function paint() {
    const keep = new Set();
    const source = state.entries.map(({ note }) => note);
    const projection = state.expression.swing || state.expression.strum
      ? applyTimingExpression(source, { start: state.start, length: state.length, bpm: state.bpm, expression: state.expression })
      : source;
    displayed.clear();
    for (const [index, { id, note }] of state.entries.entries()) {
      const timing = projection[index];
      displayed.set(id, timing);
      keep.add(id);
      let node = drawn.get(id);
      if (!node) {
        node = document.createElement('button');
        node.type = 'button';
        node.className = 'piano-roll-note';
        node.dataset.note = id;
        node.setAttribute('role', 'option');
        node.innerHTML = '<span class="piano-roll-note-text"></span><span class="piano-roll-resize" aria-hidden="true"></span>';
        drawn.set(id, node);
        canvas.append(node);
      }
      node.style.left = `${timing.start * beatWidth}px`;
      node.style.top = `${pitchTop(note.pitch) + 2}px`;
      node.style.width = `${Math.max(3, timing.duration * beatWidth)}px`;
      node.setAttribute('aria-selected', String(state.selected.has(id)));
      const name = pitchName(note.pitch);
      const velocity = note.velocity ?? 100;
      node.firstElementChild.textContent = name;
      node.dataset.velocity = velocity;
      node.style.setProperty('--roll-velocity', velocity / 127);
      node.title = `${name} · vélocité ${velocity}`;
      node.setAttribute('aria-label', `${name}, temps ${Number((state.start + timing.start + 1).toFixed(2))}, durée ${Number(timing.duration.toFixed(2))}, vélocité ${velocity}`);
    }
    for (const [id, node] of drawn) {
      if (!keep.has(id)) {
        node.remove();
        drawn.delete(id);
      }
    }
  }

  function snapshot() {
    return { entries: state.entries, selected: new Set(state.selected), expression: state.expression };
  }

  function updatePreview() {
    for (const button of playButtons) {
      const solo = button.dataset.rollPlay === 'solo';
      const playing = preview?.scope === button.dataset.rollPlay;
      button.disabled = solo && !playing && !state.entries.length;
      if (button.getAttribute('aria-pressed') === String(playing)) continue;
      button.setAttribute('aria-pressed', String(playing));
      button.setAttribute('aria-label', playing ? 'Arrêter la lecture' : solo ? 'Écouter le clip seul' : 'Écouter le clip dans le projet');
      button.innerHTML = `${icon(playing ? 'square' : 'play')} ${solo ? 'Solo' : 'Ensemble'}`;
    }
  }

  function stopClip(inform = true) {
    if (!preview) return;
    clearTimeout(preview.timer);
    cancelAnimationFrame(preview.frame);
    preview = undefined;
    updatePreview();
    if (inform) onStop?.();
  }

  async function toggleClip(scope) {
    if (preview?.scope === scope) {
      stopClip();
      return;
    }
    if (!onPlay || gesture || (scope === 'solo' && !state.entries.length)) return;
    stopClip();
    const session = { scope };
    preview = session;
    updatePreview();
    try {
      const result = await onPlay({ ...clipData(), scope });
      if (preview !== session) return;
      if (!Number.isFinite(result?.duration) || result.duration <= 0) {
        stopClip(false);
        return;
      }
      if (getPlaybackPosition) {
        const follow = () => {
          if (preview !== session) return;
          const beat = getPlaybackPosition();
          if (beat == null) {
            stopClip(false);
            return;
          }
          const position = clamp(beat - state.start, 0, state.length);
          playhead.style.left = `${position * beatWidth}px`;
          const view = scroller.getBoundingClientRect();
          const line = playhead.getBoundingClientRect();
          if (line.right > view.right - 12) scroller.scrollLeft += line.right - view.right + 20;
          session.frame = requestAnimationFrame(follow);
        };
        session.frame = requestAnimationFrame(follow);
      } else {
        session.timer = setTimeout(() => { if (preview === session) stopClip(false); }, result.duration * 1000 + 40);
      }
    } catch (error) {
      if (preview !== session) return;
      stopClip(false);
      updateStatus(error.message || 'Impossible de lire ce clip MIDI.');
    }
  }

  function emit(previous) {
    stopClip();
    state.history.push(previous);
    if (state.history.length > 40) state.history.shift();
    state.redo = [];
    paint();
    change();
    updateStatus();
  }

  function clipData() {
    const expression = Object.keys(state.expression).length ? copyExpression(state.expression) : undefined;
    return { clipId: state.id, length: state.length, notes: state.entries.map(({ note }) => copyNote(note)), expression };
  }

  function change(historyMode = 'edit') {
    onChange?.({ ...clipData(), historyMode });
  }

  function restore(from, to) {
    if (onHistory) {
      if (state.readOnly) return;
      stopClip();
      onHistory(from === state.history ? 'undo' : 'redo');
      return;
    }
    const previous = from.pop();
    if (!previous || state.readOnly) return;
    stopClip();
    to.push(snapshot());
    state.entries = previous.entries;
    state.selected = previous.selected;
    state.expression = previous.expression;
    paint();
    updateStatus();
    change(from === state.history ? 'undo' : 'redo');
  }

  function selectNote(id, additive) {
    if (additive && state.selected.has(id)) state.selected.delete(id);
    else if (additive) state.selected.add(id);
    else if (!state.selected.has(id)) state.selected = new Set([id]);
  }

  function showSelection() {
    for (const [id, node] of drawn) node.setAttribute('aria-selected', String(state.selected.has(id)));
    updateStatus();
  }

  function selectAllNotes() {
    if (state.readOnly || gesture || !state.entries.length) return;
    state.selected = new Set(state.entries.map(({ id }) => id));
    state.multiple = false;
    state.tool = 'select';
    updateTool();
    showSelection();
  }

  function alignNotes() {
    if (align.disabled) return;
    const previous = snapshot();
    const current = state.entries.filter(({ id }) => state.selected.has(id));
    const start = current.reduce((earliest, { note }) => Math.min(earliest, note.start), Infinity);
    if (current.every(({ note }) => note.start === start)) return;
    state.entries = state.entries.map((entry) => state.selected.has(entry.id) ? { ...entry, note: { ...entry.note, start } } : entry);
    emit(previous);
  }

  function deleteNotes() {
    if (remove.disabled) return;
    const previous = snapshot();
    state.entries = state.entries.filter(({ id }) => !state.selected.has(id));
    state.selected.clear();
    canvas.focus({ preventScroll: true });
    emit(previous);
  }

  function divide(entry, time) {
    if (!entry || state.readOnly) return;
    const at = snap(time) - ((displayed.get(entry.id)?.start ?? entry.note.start) - entry.note.start);
    if (at <= entry.note.start + epsilon || at >= entry.note.start + entry.note.duration - epsilon) {
      updateStatus('Choisissez une ligne de grille à l’intérieur de la note.');
      return;
    }
    const previous = snapshot();
    const [left, right] = splitNote(entry.note, at);
    const rightId = ++nextId;
    state.entries = state.entries.flatMap((candidate) => candidate.id === entry.id
      ? [{ id: entry.id, note: left }, { id: rightId, note: right }]
      : [candidate]);
    state.selected = new Set([entry.id, rightId]);
    emit(previous);
  }

  function point(event) {
    const bounds = canvas.getBoundingClientRect();
    return {
      time: clamp((event.clientX - bounds.left) / beatWidth, 0, state.length),
      pitch: clamp(maxPitch - Math.floor((event.clientY - bounds.top) / rowHeight), 0, maxPitch),
    };
  }

  function startNote(time, pitch) {
    const step = 4 / state.grid;
    const start = clamp(snap(time, Math.floor), 0, latestStart());
    const end = clamp(snap(start + epsilon, Math.ceil), start, state.length);
    const duration = Math.min(state.length - start, end - start > epsilon ? end - start : step);
    return { id: ++nextId, note: { pitch, start, duration, velocity: 96, bends: [] } };
  }

  function translate(entries, selection, time, pitches) {
    const moved = entries.filter(({ id }) => selection.has(id));
    if (!moved.length) return entries;
    const bounds = moved.reduce((value, { note }) => ({
      start: Math.min(value.start, note.start), end: Math.max(value.end, note.start + note.duration),
      low: Math.min(value.low, note.pitch), high: Math.max(value.high, note.pitch),
    }), { start: Infinity, end: -Infinity, low: Infinity, high: -Infinity });
    const dt = clamp(time, -bounds.start, Math.max(0, state.length - bounds.end));
    const dp = clamp(pitches, -bounds.low, maxPitch - bounds.high);
    if (Math.abs(dt) <= epsilon && !dp) return entries;
    return entries.map((entry) => selection.has(entry.id) ? { ...entry, note: moveNote(entry.note, dt, dp) } : entry);
  }

  canvas.addEventListener('pointerdown', (event) => {
    if (!state || state.readOnly || gesture || event.button !== 0) return;
    const hit = event.target.closest('[data-note]');
    const entry = state.entries.find(({ id }) => id === Number(hit?.dataset.note));
    const coordinate = point(event);
    const additive = event.shiftKey || state.multiple;
    if (state.tool === 'split') {
      if (entry) {
        event.preventDefault();
        divide(entry, coordinate.time);
      }
      return;
    }
    if (!entry && state.tool !== 'draw') {
      if (!additive) state.selected.clear();
      showSelection();
      return;
    }
    event.preventDefault();
    const previous = snapshot();
    let kind;
    let note = entry;
    if (entry) {
      const resize = event.target.closest('.piano-roll-resize') && !(state.selected.size > 1 && state.selected.has(entry.id));
      if (resize) {
        if (!state.selected.has(entry.id)) state.selected = new Set([entry.id]);
      } else {
        selectNote(entry.id, additive);
        onPreview?.(entry.note.pitch, entry.note.velocity);
        if (!state.selected.has(entry.id)) {
          showSelection();
          return;
        }
      }
      kind = resize ? 'resize' : 'move';
    } else {
      stopClip();
      note = startNote(coordinate.time, coordinate.pitch);
      state.entries = [...state.entries, note];
      if (!additive) state.selected.clear();
      state.selected.add(note.id);
      kind = 'draw';
      onPreview?.(coordinate.pitch, note.note.velocity);
    }
    canvas.focus({ preventScroll: true });
    cursor.hidden = true;
    canvas.setPointerCapture(event.pointerId);
    gesture = { pointer: event.pointerId, kind, previous, note, coordinate, x: event.clientX, y: event.clientY, changed: kind === 'draw' };
    if (kind === 'draw') paint();
    showSelection();
  });

  canvas.addEventListener('pointermove', (event) => {
    if (!gesture || event.pointerId !== gesture.pointer) return;
    const { kind, note: entry, previous, coordinate, x, y } = gesture;
    if (!gesture.moved && Math.max(Math.abs(event.clientX - x), Math.abs(event.clientY - y)) < 4) return;
    if (!gesture.moved) stopClip();
    gesture.moved = true;
    const at = point(event);
    const note = entry.note;
    const step = 4 / state.grid;
    if (kind === 'move') {
      const horizontal = Math.abs(event.clientX - x) >= 4 ? snap(note.start + at.time - coordinate.time) - note.start : 0;
      state.entries = translate(previous.entries, state.selected, horizontal, at.pitch - coordinate.pitch);
      gesture.changed = state.entries !== previous.entries;
    } else if (kind === 'resize') {
      const minimum = Math.min(note.duration, step, state.length - note.start);
      const end = clamp(snap(note.start + note.duration + at.time - coordinate.time), note.start + minimum, state.length);
      const duration = end - note.start;
      gesture.changed = Math.abs(duration - note.duration) > epsilon;
      state.entries = gesture.changed ? previous.entries.map((item) => item.id === entry.id
        ? { ...entry, note: trimNote(note, duration) }
        : item) : previous.entries;
    } else {
      const head = clamp(snap(at.time, Math.floor), 0, state.length);
      const start = Math.min(head, note.start);
      const end = Math.min(state.length, Math.max(head + step, note.start + note.duration));
      state.entries = [...previous.entries, { ...entry, note: { ...note, start, duration: end - start } }];
    }
    paint();
  });

  function finish(event, canceled = false) {
    if (!gesture || (event && event.pointerId !== gesture.pointer)) return;
    const { previous, changed } = gesture;
    gesture = undefined;
    if (canceled) {
      state.entries = previous.entries;
      state.selected = previous.selected;
      paint();
      updateStatus();
    } else if (changed) emit(previous);
  }

  canvas.addEventListener('pointerup', (event) => finish(event));
  canvas.addEventListener('pointercancel', (event) => finish(event, true));
  canvas.addEventListener('lostpointercapture', (event) => finish(event, true));
  canvas.addEventListener('click', (event) => {
    if (event.detail !== 0 && !state.readOnly) return;
    const id = Number(event.target.closest('[data-note]')?.dataset.note);
    const entry = state.entries.find((candidate) => candidate.id === id);
    if (entry) {
      if (!state.readOnly && state.tool === 'split') {
        const timing = displayed.get(entry.id) ?? entry.note;
        divide(entry, timing.start + timing.duration / 2);
        return;
      }
      if (!state.readOnly) {
        selectNote(entry.id, event.shiftKey || state.multiple);
        showSelection();
      }
      onPreview?.(entry.note.pitch, entry.note.velocity);
    }
  });
  keys.addEventListener('click', (event) => {
    const key = event.target.closest('[data-roll-pitch]');
    if (!key) return;
    const pitch = Number(key.dataset.rollPitch);
    setKeyboardKey(pitch);
    onPreview?.(pitch);
  });
  keys.addEventListener('keydown', (event) => {
    const direction = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0;
    if (!direction) return;
    event.preventDefault();
    event.stopPropagation();
    const pitch = clamp(keyboardKey + direction, 0, maxPitch);
    setKeyboardKey(pitch);
    keysByPitch.get(pitch).focus();
    onPreview?.(pitch);
  });
  function setKeyboardKey(pitch) {
    keysByPitch.get(keyboardKey).tabIndex = -1;
    keyboardKey = pitch;
    keysByPitch.get(keyboardKey).tabIndex = 0;
  }
  for (const button of toolButtons) button.addEventListener('click', () => {
    state.tool = button.dataset.rollTool;
    updateTool();
  });
  multiple.addEventListener('click', () => {
    state.multiple = !state.multiple;
    updateTool();
  });
  selectAllControl.addEventListener('click', selectAllNotes);
  division.addEventListener('change', () => {
    state.grid = Number(division.value);
    updateRuler();
  });
  align.addEventListener('click', alignNotes);
  remove.addEventListener('click', deleteNotes);
  undoButton.addEventListener('click', () => restore(state.history, state.redo));
  redoButton.addEventListener('click', () => restore(state.redo, state.history));
  for (const button of playButtons) button.addEventListener('click', () => { void toggleClip(button.dataset.rollPlay); });
  for (const [button, direction] of [[previousButton, -1], [nextButton, 1]]) {
    button.addEventListener('click', () => {
      if (!onNavigate || gesture) return;
      stopClip();
      onNavigate(direction);
    });
  }
  for (const button of trackControls) button.addEventListener('click', () => {
    if (!onTrackControl || state.readOnly) return;
    stopClip();
    const key = button.dataset.rollTrack;
    const next = !state.trackOptions[key];
    if (onTrackControl(key, next) === false) return;
    state.trackOptions = { ...state.trackOptions, [key]: next };
    updateTrackControls();
    updateStatus();
  });
  bpmControl.addEventListener('input', () => {
    const bpm = bpmControl.valueAsNumber;
    if (!onTempo || !Number.isFinite(bpm) || bpm < 30 || bpm > 300) return;
    state.bpm = onTempo(bpm) ?? bpm;
    paint();
    updateStatus();
  });
  bpmControl.addEventListener('change', () => {
    const bpm = bpmControl.valueAsNumber;
    if (onTempo && Number.isFinite(bpm)) state.bpm = onTempo(clamp(bpm, 30, 300)) ?? state.bpm;
    bpmControl.value = String(state.bpm);
  });
  metronomeControl.addEventListener('click', () => {
    if (!onMetronome) return;
    state.metronome = onMetronome(!state.metronome);
    updateTrackControls();
  });
  quantizeControl.addEventListener('click', () => {
    if (!onQuantize || state.readOnly) return;
    stopClip();
    onQuantize(state.grid);
  });
  clearQuantizeControl.addEventListener('click', () => {
    if (!onQuantize || state.readOnly) return;
    stopClip();
    onQuantize(null);
  });

  for (const button of expressionButtons) button.addEventListener('click', () => {
    const kind = button.dataset.rollExpression;
    state.expressionPanel = state.expressionPanel === kind ? undefined : kind;
    if (state.expressionPanel === 'strum' && !state.expression.strum) {
      setExpression('strum', { delayMs: 16, direction: 'up' });
    } else updateExpression();
  });
  autoVelocity.addEventListener('click', () => {
    state.expressionPanel = 'velocity';
    if (!changeVelocities()) updateExpression();
  });
  autoSwing.addEventListener('click', () => {
    state.expressionPanel = 'swing';
    const suggestion = suggestSwing(state.entries.map(({ note }) => note), {
      start: state.start, length: state.length, bpm: state.bpm,
    });
    if (!suggestion || !setExpression('swing', suggestion)) updateExpression();
  });
  for (const [name, range] of expressionRanges) {
    range.addEventListener('input', () => showRangeValue(name, range.value));
    range.addEventListener('change', () => {
      const value = Number(range.value);
      if (name === 'velocity') changeVelocities(value);
      else if (name === 'strum') setExpression('strum', { ...strumSettings(), delayMs: value });
      else setExpression('swing', { ...swingSettings(), amount: value });
    });
  }
  strumDirection.addEventListener('change', () => setExpression('strum', { ...strumSettings(), direction: strumDirection.value }));
  swingDivision.addEventListener('change', () => setExpression('swing', { ...swingSettings(), division: Number(swingDivision.value) }));
  clearExpression.addEventListener('click', () => setExpression(state.expressionPanel, undefined));

  function showCursor() {
    cursor.hidden = false;
    cursor.style.left = `${state.cursor.time * beatWidth}px`;
    cursor.style.top = `${pitchTop(state.cursor.pitch)}px`;
    cursor.style.width = `${Math.min(4 / state.grid, state.length - state.cursor.time) * beatWidth}px`;
    const view = scroller.getBoundingClientRect();
    const mark = cursor.getBoundingClientRect();
    const left = view.left + keys.getBoundingClientRect().width;
    if (mark.left < left) scroller.scrollLeft -= left - mark.left;
    if (mark.right > view.right) scroller.scrollLeft += mark.right - view.right;
    if (mark.top < view.top + ruler.offsetHeight) scroller.scrollTop -= view.top + ruler.offsetHeight - mark.top;
    if (mark.bottom > view.bottom) scroller.scrollTop += mark.bottom - view.bottom;
    updateStatus(`${pitchName(state.cursor.pitch)}, temps ${Number((state.start + state.cursor.time + 1).toFixed(2))}. Entrée pour ajouter.`);
  }

  dialog.addEventListener('keydown', (event) => {
    if (!state || state.readOnly || gesture) return;
    const { key } = event;
    if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === 'a' &&
        !event.target.closest('input, textarea, select, [contenteditable]')) {
      event.preventDefault();
      event.stopPropagation();
      selectAllNotes();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && ['z', 'y'].includes(key.toLowerCase())) {
      event.preventDefault();
      event.stopPropagation();
      const forward = key.toLowerCase() === 'y' || event.shiftKey;
      if (forward) restore(state.redo, state.history);
      else restore(state.history, state.redo);
      return;
    }
    if (key === 'Delete' || key === 'Backspace') {
      if (event.target.matches('input, textarea, select')) return;
      event.preventDefault();
      event.stopPropagation();
      deleteNotes();
      return;
    }
    if (!canvas.contains(event.target)) return;
    const step = 4 / state.grid;
    const horizontal = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0;
    const vertical = key === 'ArrowUp' ? 1 : key === 'ArrowDown' ? -1 : 0;
    if (horizontal || vertical) {
      event.preventDefault();
      event.stopPropagation();
      if (state.selected.size) {
        const previous = snapshot();
        const moved = translate(previous.entries, state.selected, horizontal, vertical);
        if (moved === previous.entries) return;
        state.entries = moved;
        if (vertical) {
          const { note } = moved.find(({ id }) => state.selected.has(id));
          onPreview?.(note.pitch, note.velocity);
        }
        emit(previous);
      } else {
        state.cursor.time = clamp(state.cursor.time + horizontal, 0, latestStart());
        state.cursor.pitch = clamp(state.cursor.pitch + vertical, 0, maxPitch);
        showCursor();
      }
    } else if (event.target === canvas && (key === 'Enter' || key === ' ')) {
      event.preventDefault();
      event.stopPropagation();
      const previous = snapshot();
      const entry = startNote(state.cursor.time, state.cursor.pitch);
      state.entries = [...state.entries, entry];
      state.selected = new Set([entry.id]);
      cursor.hidden = true;
      onPreview?.(state.cursor.pitch, entry.note.velocity);
      emit(previous);
    }
  });

  function close() {
    if (!dialog.open) return;
    stopClip();
    finish(undefined, true);
    dialog.close();
  }

  select('[data-roll-close]').addEventListener('click', close);
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    stopClip();
    finish(undefined, true);
    onClose?.();
  });

  function open({ clipId, clipName, trackName, clipStart = 0, length, notes = [], grid = 16, readOnly = false,
    bpm = 96, expression, hasPrevious = false, hasNext = false, trackOptions = {}, quantized = false, metronome = false,
    preserveView = false }) {
    const view = preserveView && dialog.open && state?.id === clipId
      ? { left: scroller.scrollLeft, top: scroller.scrollTop, tool: state.tool, multiple: state.multiple, grid: state.grid }
      : null;
    stopClip();
    finish(undefined, true);
    const entries = notes.map((note) => ({ id: ++nextId, note: copyNote(note) }));
    const pitches = notes.map(({ pitch }) => pitch).filter(Number.isFinite).sort((a, b) => a - b);
    const centralPitch = pitches[Math.floor(pitches.length / 2)] ?? 60;
    state = {
      id: clipId, start: clipStart, length: Math.max(epsilon, length || 1), entries,
      selected: new Set(), history: [], redo: [], grid: view?.grid ?? (QUANTIZE_DIVISIONS.includes(Number(grid)) ? Number(grid) : 16),
      tool: view?.tool ?? 'draw', multiple: view?.multiple ?? false, readOnly, cursor: { time: 0, pitch: centralPitch },
      bpm, expression: copyExpression(expression), expressionPanel: undefined, trackOptions, quantized, metronome,
    };
    previousButton.disabled = !hasPrevious;
    nextButton.disabled = !hasNext;
    select('[data-roll-title]').textContent = [trackName, clipName].filter(Boolean).join(' · ');
    setKeyboardKey(centralPitch);
    cursor.hidden = true;
    playhead.style.left = '0px';
    updateRuler();
    updateTool();
    paint();
    if (!dialog.open) dialog.showModal();
    canvas.focus({ preventScroll: true });
    const first = notes.reduce((earliest, { start }) => Math.min(earliest, start), Infinity);
    scroller.scrollLeft = view?.left ?? (first > 4 && Number.isFinite(first) ? (first - 1) * beatWidth : 0);
    scroller.scrollTop = view?.top ?? (pitchTop(centralPitch) + (ruler.offsetHeight + rowHeight - scroller.clientHeight) / 2);
  }

  return { open, close };
}
