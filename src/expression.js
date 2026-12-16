const swingDivisions = [8, 16, 32];
const onsetTolerance = 1e-7;
const gridTolerance = 0.22;
const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

function onsetGroups(notes) {
  const groups = [];
  const ordered = notes.map((note, index) => ({ note, index })).sort((a, b) => a.note.start - b.note.start);
  for (const entry of ordered) {
    const last = groups.at(-1);
    if (!last || entry.note.start - last.start > onsetTolerance) {
      groups.push({ start: entry.note.start, entries: [entry], swing: 0 });
    } else {
      last.entries.push(entry);
    }
  }
  return groups;
}

function oddSubdivision(position, step) {
  const index = Math.round(position / step);
  const offset = (position - index * step) / step;
  return index % 2 !== 0 && Math.abs(offset) <= gridTolerance ? offset : null;
}

/** Apply MIDI timing effects, preserving order and shortening only shifted tails that cross a boundary. */
export function applyTimingExpression(notes, { start = 0, length, bpm = 96, expression = {} } = {}) {
  const swing = expression?.swing;
  const swingStep = swingDivisions.includes(swing?.division) ? 4 / swing.division : 0;
  const swingAmount = Number.isFinite(swing?.amount) ? clamp(swing.amount, 50, 75) : 50;
  const swingDelay = swingStep * (swingAmount - 50) / 50;
  const strum = expression?.strum;
  const delayMs = Number.isFinite(strum?.delayMs) ? clamp(strum.delayMs, 0, 100) : 0;
  const tempo = Number.isFinite(bpm) && bpm > 0 ? bpm : 96;
  const strumDelay = delayMs * tempo / 60000;
  if (!swingDelay && !strumDelay) return notes;

  const end = Number.isFinite(length) ? length : Infinity;
  const groups = onsetGroups(notes);
  const result = [...notes];

  if (swingDelay) {
    for (const [index, group] of groups.entries()) {
      if (oddSubdivision(start + group.start, swingStep) === null) continue;
      const nextStart = groups[index + 1]?.start ?? Infinity;
      const latestStart = group.entries.at(-1).note.start;
      const room = Math.min(end, nextStart) - latestStart - onsetTolerance;
      group.swing = Math.max(0, Math.min(swingDelay, room));
    }
  }

  for (const [index, group] of groups.entries()) {
    const next = groups[index + 1];
    const nextStart = next ? next.start + next.swing : Infinity;
    const latestStart = group.entries.at(-1).note.start;
    let ordered = group.entries;
    let spread = 0;
    if (strumDelay && ordered.length > 1) {
      const direction = strum.direction === 'down' ? -1 : 1;
      ordered = [...ordered].sort((a, b) => direction * (a.note.pitch - b.note.pitch));
      const room = Math.min(end, nextStart) - latestStart - group.swing - onsetTolerance;
      spread = Math.max(0, Math.min(strumDelay, room / (ordered.length - 1)));
    }

    for (const [rank, { note, index: noteIndex }] of ordered.entries()) {
      const offset = group.swing + rank * spread;
      if (offset <= 0) continue;

      const shiftedStart = note.start + offset;
      const originalOverlap = next && note.start + note.duration > next.start + onsetTolerance;
      const limit = originalOverlap ? end : Math.min(end, nextStart);
      const duration = Math.min(note.duration, limit - shiftedStart);
      result[noteIndex] = { ...note, start: shiftedStart, duration };
    }
  }
  return result;
}

/** Shape accents by metrical position, phrase entrances and pitch within chords. */
export function autoVelocities(notes, { start = 0, intensity = 50 } = {}) {
  const blend = Number.isFinite(intensity) ? clamp(intensity, 0, 100) / 100 : 0.5;
  if (!blend) return notes;
  const groups = onsetGroups(notes);
  const result = [...notes];
  let previousEnd = -Infinity;

  for (const [ordinal, group] of groups.entries()) {
    const beat = start + group.start;
    const nearestBeat = Math.round(beat);
    const nearBeat = Math.abs(beat - nearestBeat) < 0.11;
    const nearEighth = Math.abs(beat * 2 - Math.round(beat * 2)) < 0.22;
    const meter = nearBeat ? (nearestBeat % 4 === 0 ? 17 : 8) : nearEighth ? -3 : -8;
    const entrance = group.start - previousEnd >= 0.35 ? 7 : 0;
    const highest = group.entries.reduce((pitch, entry) => Math.max(pitch, entry.note.pitch), 0);

    for (const { note, index } of group.entries) {
      const voicing = group.entries.length > 1 ? (note.pitch === highest ? 4 : -4) : 0;
      const variation = (ordinal * 17 + note.pitch * 13) % 11 - 5;
      const target = 80 + meter + entrance + voicing + variation;
      const original = Number.isFinite(note.velocity) ? note.velocity : 90;
      const velocity = Math.round(clamp(original + (target - original) * blend, 24, 118));
      if (velocity !== note.velocity) result[index] = { ...note, velocity };
      previousEnd = Math.max(previousEnd, note.start + note.duration);
    }
  }
  return result;
}

/** Pick the subdivision supported by the phrase and vary the strength around its groove. */
export function suggestSwing(notes, { start = 0, length, bpm = 96 } = {}, random = Math.random) {
  const groups = onsetGroups(notes.filter((note) => !Number.isFinite(length) || note.start < length));
  let division = 8;
  let support = 0;
  let lag = 0;

  for (const candidate of swingDivisions) {
    const step = 4 / candidate;
    let evidence = 0;
    let offsetSum = 0;
    for (const group of groups) {
      const offset = oddSubdivision(start + group.start, step);
      if (offset === null) continue;
      const weight = 1 - Math.abs(offset) / (2 * gridTolerance);
      evidence += weight;
      offsetSum += weight * offset;
    }
    if (evidence > support) {
      division = candidate;
      support = evidence;
      lag = offsetSum / evidence;
    }
  }

  const tempo = Number.isFinite(bpm) && bpm > 0 ? bpm : 96;
  const slowerFeel = clamp((125 - tempo) / 20, -3, 3);
  const density = support / Math.max(1, groups.length);
  const fineGrid = division === 32 ? -2 : 0;
  const amount = Math.round(clamp(56 + density * 9 + slowerFeel + lag * 14 + fineGrid + (clamp(random(), 0, 1) - 0.5) * 6, 51, 73));
  return { amount, division };
}
