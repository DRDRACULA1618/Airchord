import { icon } from './icons.js';
import './drum-sequencer.css';

const divisions = [8, 16, 32];
const lengths = [4, 8, 16];
const normal = 92;
const accent = 120;
const accentThreshold = 108;
const epsilon = 1e-7;
const timelineEnd = 16_384;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const copyTracks = (tracks) => tracks.map((track) => ({ ...track, hits: [...(track.hits ?? [])] }));

function applyColor(node, track) {
  for (const key of ['color', 'tint', 'ink']) {
    if (track[key]) node.style.setProperty(`--drum-${key}`, track[key]);
  }
}

export function initDrumSequencer({ onToggle, onPreview, onPlay, onStop, onClose, onNavigate, onHistory, getHistory } = {}) {
  const dialog = document.createElement('dialog');
  dialog.className = 'studio-dialog drum-sequencer-dialog';
  dialog.setAttribute('aria-labelledby', 'drum-sequencer-title');
  dialog.innerHTML = `<header class="dialog-head">
    <div><h2 id="drum-sequencer-title">Séquenceur de batterie</h2><p data-drum-location></p></div>
    <button type="button" class="icon-button" data-drum-close aria-label="Fermer le séquenceur de batterie">${icon('x')}</button>
  </header>
  <div class="drum-sequencer-toolbar">
    <div class="drum-sequencer-settings">
      <label>Grille <select data-drum-division>${divisions.map((number) => `<option value="${number}">1/${number}</option>`).join('')}</select></label>
      <label>Mesures <select data-drum-bars></select></label>
      <button type="button" class="button" data-drum-accent aria-pressed="false" title="Modifier la force des frappes (Maj + clic)">${icon('zap')} Accent</button>
      <button type="button" class="icon-button" data-drum-undo aria-label="Annuler" title="Annuler">${icon('undo')}</button>
      <button type="button" class="icon-button" data-drum-redo aria-label="Rétablir" title="Rétablir">${icon('redo')}</button>
    </div>
    <div class="drum-sequencer-transport">
      <div class="drum-sequencer-navigation" role="group" aria-label="Déplacer la fenêtre du séquenceur">
        <button type="button" class="icon-button" data-drum-prev aria-label="Mesures précédentes">${icon('chevron-down')}</button>
        <button type="button" class="icon-button" data-drum-next aria-label="Mesures suivantes">${icon('chevron-down')}</button>
      </div>
      <button type="button" class="button primary" data-drum-play aria-pressed="false">${icon('play')} Écouter</button>
    </div>
  </div>
  <div class="drum-sequencer-scroll">
    <div class="drum-sequencer-pattern" aria-label="Pas des pistes de percussion"></div>
    <p class="drum-sequencer-empty" hidden>Ajoutez une piste de percussion pour créer un rythme.</p>
  </div>
  <p class="drum-sequencer-readout" role="status"></p>`;
  document.body.append(dialog);

  const select = (selector) => dialog.querySelector(selector);
  const pattern = select('.drum-sequencer-pattern');
  const scroller = select('.drum-sequencer-scroll');
  const empty = select('.drum-sequencer-empty');
  const location = select('[data-drum-location]');
  const divisionControl = select('[data-drum-division]');
  const barsControl = select('[data-drum-bars]');
  const accentControl = select('[data-drum-accent]');
  const undoControl = select('[data-drum-undo]');
  const redoControl = select('[data-drum-redo]');
  const playControl = select('[data-drum-play]');
  const previousControl = select('[data-drum-prev]');
  const nextControl = select('[data-drum-next]');
  const readout = select('.drum-sequencer-readout');
  select('.drum-sequencer-navigation').hidden = !onNavigate;
  let state;
  let rows = new Map();
  let columns = [];
  let preview;
  let frame;
  let playColumn = -1;
  let preferredDivision = 16;

  const stepSize = () => 4 / state.division;
  const stepCount = () => Math.ceil(state.length / stepSize() - epsilon);
  const columnAt = (position) => Math.floor((position + epsilon) / stepSize());
  const accented = (velocity) => velocity >= accentThreshold;

  function announce(message) {
    readout.textContent = message || (state.readOnly ? 'Lecture seule.' : state.accent
      ? 'Touchez un pas pour choisir une frappe normale ou accentuée.'
      : 'Touchez un pas pour ajouter ou retirer une frappe.');
  }

  function syncAccent() {
    accentControl.setAttribute('aria-pressed', String(state.accent));
    accentControl.disabled = state.readOnly || !state.tracks.length;
  }

  function classifyColumn(node, index) {
    const time = index * stepSize();
    node.classList.toggle('is-beat-start', Number.isInteger(time));
    node.classList.toggle('is-bar-start', time % 4 === 0);
  }

  function showHit(button, track, index, velocity) {
    const perMeasure = state.division;
    const measure = Math.floor(index / perMeasure) + 1;
    const step = index % perMeasure + 1;
    button.setAttribute('aria-pressed', String(velocity > 0));
    button.setAttribute('aria-label', `${track.name}, mesure ${measure}, pas ${step}${accented(velocity) ? ', accentué' : ''}`);
    button.classList.toggle('is-accent', accented(velocity));
    button.dataset.velocity = velocity;
  }

  function paintTrack(track) {
    const steps = rows.get(track.id);
    if (!steps) return;
    const velocities = new Map();
    for (const hit of track.hits) {
      const index = columnAt(hit.start);
      velocities.set(index, Math.max(velocities.get(index) || 0, hit.velocity || normal));
    }
    for (const [index, button] of steps.entries()) showHit(button, track, index, velocities.get(index) || 0);
  }

  function paintTransport() {
    const playing = Boolean(preview);
    playControl.disabled = !state.tracks.length || !onPlay;
    playControl.setAttribute('aria-pressed', String(playing));
    playControl.innerHTML = playing ? `${icon('square')} Arrêter` : `${icon('play')} Écouter`;
  }

  function showPosition() {
    const measure = Math.floor(state.start / 4) + 1;
    const beat = Number((state.start % 4 + 1).toFixed(2));
    location.textContent = `Mesure ${measure}${beat === 1 ? '' : `, temps ${beat}`} · ${state.bpm} BPM`;
    previousControl.disabled = state.start <= 0;
    nextControl.disabled = state.start + state.length >= timelineEnd;
  }

  function focusStep(trackId, column, focus = true) {
    const steps = rows.get(trackId);
    const button = steps?.[clamp(column, 0, steps.length - 1)];
    if (!button) return;
    pattern.querySelector('[data-drum-step][tabindex="0"]')?.setAttribute('tabindex', '-1');
    button.tabIndex = 0;
    if (focus) button.focus();
  }

  function buildPattern() {
    const focused = document.activeElement?.closest('[data-drum-step]');
    rows = new Map();
    const count = stepCount();
    columns = Array.from({ length: count }, () => []);
    pattern.style.setProperty('--drum-steps', count);
    pattern.style.setProperty('--drum-beat-steps', state.division / 4);
    pattern.hidden = !state.tracks.length;
    empty.hidden = Boolean(state.tracks.length);
    const content = document.createDocumentFragment();
    const corner = document.createElement('div');
    corner.className = 'drum-sequencer-corner';
    corner.textContent = 'Pistes';
    content.append(corner);
    for (const [index, column] of columns.entries()) {
      const header = document.createElement('div');
      header.className = 'drum-sequencer-count';
      header.dataset.drumCount = index;
      header.textContent = String(index % state.division + 1);
      header.title = `Mesure ${Math.floor(index / state.division) + 1} · pas ${index % state.division + 1}`;
      header.setAttribute('aria-hidden', 'true');
      classifyColumn(header, index);
      column.push(header);
      content.append(header);
    }
    for (const track of state.tracks) {
      const pad = document.createElement('button');
      pad.type = 'button';
      pad.className = 'drum-sequencer-pad';
      pad.dataset.drumPad = track.id;
      pad.setAttribute('aria-label', `Écouter ${track.name}`);
      pad.title = track.name;
      pad.innerHTML = '<i class="drum-sequencer-pad-dot" aria-hidden="true"></i><span></span>';
      pad.lastElementChild.textContent = track.name;
      applyColor(pad, track);
      content.append(pad);

      const steps = [];
      rows.set(track.id, steps);
      for (const [index, column] of columns.entries()) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'drum-sequencer-step';
        button.dataset.drumStep = '';
        button.dataset.track = track.id;
        button.dataset.index = index;
        button.dataset.start = index * stepSize();
        button.tabIndex = -1;
        if (state.readOnly) button.setAttribute('aria-disabled', 'true');
        classifyColumn(button, index);
        applyColor(button, track);
        steps.push(button);
        column.push(button);
        content.append(button);
      }
      paintTrack(track);
    }
    pattern.replaceChildren(content);
    if (focused && rows.has(focused.dataset.track)) focusStep(focused.dataset.track, Number(focused.dataset.index));
    else if (state.tracks.length) focusStep(state.tracks[0].id, 0, false);
    for (const node of columns[playColumn] ?? []) node.classList.add('is-playing');
    syncAccent();
    paintTransport();
  }

  function update(tracks) {
    if (!state) return;
    const previous = state.tracks;
    state.tracks = copyTracks(tracks);
    const canPatch = previous.length === state.tracks.length && previous.every((track, index) =>
      ['id', 'name', 'color', 'tint', 'ink'].every((key) => track[key] === state.tracks[index][key]));
    if (canPatch) state.tracks.forEach(paintTrack);
    else buildPattern();
    syncHistory();
  }

  function syncHistory() {
    const history = getHistory?.() ?? {};
    undoControl.disabled = state.readOnly || !history.undo;
    redoControl.disabled = state.readOnly || !history.redo;
  }

  function toggleStep(button, forceAccent = false) {
    if (state.readOnly) return;
    const track = state.tracks.find(({ id }) => id === button.dataset.track);
    if (!track) return;
    const index = Number(button.dataset.index);
    const start = index * stepSize();
    const old = Number(button.dataset.velocity);
    const velocity = forceAccent || state.accent ? (accented(old) ? normal : accent) : old ? 0 : normal;
    const previous = track.hits;
    track.hits = previous.filter((hit) => columnAt(hit.start) !== index);
    if (velocity) track.hits.push({ start, velocity });
    paintTrack(track);
    try {
      if (onToggle?.({ trackId: track.id, start, step: stepSize(), velocity }) === false) {
        track.hits = previous;
        paintTrack(track);
        return;
      }
    } catch (error) {
      track.hits = previous;
      paintTrack(track);
      announce(error.message || 'Impossible de changer cette frappe.');
      return;
    }
    if (velocity) onPreview?.(track.id, velocity);
  }

  function markColumn(next) {
    if (next === playColumn) return;
    for (const node of columns[playColumn] ?? []) node.classList.remove('is-playing');
    playColumn = next;
    for (const node of columns[playColumn] ?? []) node.classList.add('is-playing');
  }

  function stopPreview(inform = true) {
    if (!preview) return;
    preview = undefined;
    cancelAnimationFrame(frame);
    markColumn(-1);
    paintTransport();
    if (inform) onStop?.();
  }

  async function togglePreview() {
    if (preview) {
      stopPreview();
      return;
    }
    if (!state.tracks.length || !onPlay) return;
    const session = { start: state.start, length: state.length, bpm: state.bpm };
    preview = session;
    paintTransport();
    try {
      const started = await onPlay({ start: session.start, length: session.length });
      if (preview !== session) return;
      if (started === false) {
        stopPreview(false);
        return;
      }
      const startTime = performance.now();
      const tick = (time) => {
        if (preview !== session) return;
        const elapsed = Math.max(0, time - startTime) * session.bpm / 60000;
        if (elapsed >= session.length) {
          stopPreview(false);
          return;
        }
        markColumn(columnAt(elapsed));
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    } catch (error) {
      if (preview !== session) return;
      stopPreview(false);
      announce(error.message || 'Impossible de jouer la séquence.');
    }
  }

  function changeWindow() {
    stopPreview();
    state.division = Number(divisionControl.value);
    preferredDivision = state.division;
    state.length = Number(barsControl.value);
    buildPattern();
    showPosition();
  }

  function navigate(direction) {
    const start = clamp(state.start + direction * state.length, 0, timelineEnd - state.length);
    if (!onNavigate || start === state.start) return;
    stopPreview();
    try {
      const tracks = onNavigate(start);
      if (!Array.isArray(tracks)) return;
      state.start = start;
      update(tracks);
      showPosition();
      announce();
      scroller.scrollLeft = 0;
    } catch (error) {
      announce(error.message || 'Impossible de changer de mesure.');
    }
  }

  divisionControl.addEventListener('change', changeWindow);
  barsControl.addEventListener('change', changeWindow);
  accentControl.addEventListener('click', () => {
    state.accent = !state.accent;
    syncAccent();
    announce();
  });
  for (const [control, direction] of [[undoControl, 'undo'], [redoControl, 'redo']]) {
    control.hidden = !onHistory;
    control.addEventListener('click', () => {
      if (control.disabled) return;
      stopPreview();
      onHistory(direction);
      syncHistory();
    });
  }
  playControl.addEventListener('click', togglePreview);
  previousControl.addEventListener('click', () => navigate(-1));
  nextControl.addEventListener('click', () => navigate(1));
  select('[data-drum-close]').addEventListener('click', close);
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    stopPreview();
    onClose?.();
  });
  pattern.addEventListener('click', (event) => {
    const pad = event.target.closest('[data-drum-pad]');
    if (pad) {
      onPreview?.(pad.dataset.drumPad);
      return;
    }
    const button = event.target.closest('[data-drum-step]');
    if (button) {
      focusStep(button.dataset.track, Number(button.dataset.index), false);
      toggleStep(button, event.shiftKey);
    }
  });
  pattern.addEventListener('contextmenu', (event) => {
    const button = event.target.closest('[data-drum-step]');
    if (!button || state.readOnly || event.pointerType === 'touch') return;
    event.preventDefault();
    toggleStep(button, true);
  });
  pattern.addEventListener('keydown', (event) => {
    const button = event.target.closest('[data-drum-step]');
    if (!button) return;
    const trackIndex = state.tracks.findIndex(({ id }) => id === button.dataset.track);
    let row = trackIndex;
    let column = Number(button.dataset.index);
    switch (event.key) {
      case 'ArrowUp': row -= 1; break;
      case 'ArrowDown': row += 1; break;
      case 'ArrowLeft': column -= 1; break;
      case 'ArrowRight': column += 1; break;
      case 'Home': column = 0; break;
      case 'End': column = stepCount() - 1; break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    focusStep(state.tracks[clamp(row, 0, state.tracks.length - 1)].id, column);
  });

  function open({ start = 0, bpm = 96, length = 4, tracks = [], readOnly = false }) {
    stopPreview();
    const rounded = clamp(Math.ceil(length / 4) * 4, 4, 16);
    state = { start, bpm, length: rounded, tracks: copyTracks(tracks), division: preferredDivision, accent: false, readOnly };
    const choices = [...new Set([...lengths, rounded])].sort((first, second) => first - second);
    barsControl.replaceChildren(...choices.map((beats) => new Option(String(beats / 4), String(beats))));
    barsControl.value = String(rounded);
    divisionControl.value = String(state.division);
    showPosition();
    dialog.classList.toggle('is-readonly', readOnly);
    buildPattern();
    syncHistory();
    announce();
    scroller.scrollLeft = 0;
    scroller.scrollTop = 0;
    if (!dialog.open) dialog.showModal();
  }

  function close() {
    if (!dialog.open) return;
    stopPreview();
    dialog.close();
  }

  return { open, update, close };
}
