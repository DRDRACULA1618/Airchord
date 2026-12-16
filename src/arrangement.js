import { trackMeta } from './demo.js';
import { applyTimingExpression } from './expression.js';
import { tuneNote } from './perfect-tune.js';
import { makeTempoTimeline, rebaseRecordingNote } from './tempo-map.js';

export const QUANTIZE_DIVISIONS = Object.freeze([4, 8, 16, 32]);

const overlapBeats = 0.06;
const epsilon = 1e-8;

function quantizedNote(note, clip, step) {
  const first = Math.ceil(clip.start / step);
  const last = Math.ceil((clip.start + clip.length) / step) - 1;
  const closest = Math.round((clip.start + note.start) / step);
  const snapped = first <= last ? Math.max(first, Math.min(last, closest)) * step - clip.start : note.start;
  const start = snapped >= 0 && snapped < clip.length ? snapped : 0;
  const duration = Math.min(note.duration, clip.length - start);
  return { ...note, start, duration };
}

function markPolyphony(entries, noteKey) {
  let previous;
  let sustaining;
  let latestEnd = -Infinity;

  for (const entry of entries) {
    const note = entry[noteKey];
    if (previous && note.start - previous[noteKey].start <= epsilon) {
      previous.polyphonic = true;
      entry.polyphonic = true;
    }
    if (sustaining && latestEnd - note.start > overlapBeats + epsilon) {
      sustaining.polyphonic = true;
      entry.polyphonic = true;
    }
    const end = note.start + note.duration;
    if (end > latestEnd) {
      sustaining = entry;
      latestEnd = end;
    }
    previous = entry;
  }
}

function addLegato(entries, step) {
  const maxRest = Math.min(0.75, Math.max(0.25, step ?? 0.5));

  for (let index = 1; index < entries.length; index += 1) {
    const previous = entries[index - 1];
    const current = entries[index];
    if (previous.polyphonic || current.polyphonic) continue;

    const from = previous.note;
    const to = current.note;
    if (to.start - from.start <= epsilon || to.pitch === from.pitch) continue;

    const fromEnd = from.start + from.duration;
    const toEnd = to.start + to.duration;
    const earlier = entries[index - 2]?.note;
    const nextStart = entries[index + 1]?.note.start ?? Infinity;
    if (toEnd - fromEnd <= epsilon || fromEnd > nextStart + epsilon ||
      (earlier && earlier.start + earlier.duration > to.start + epsilon)) continue;

    const rest = to.start - fromEnd;
    const phraseRest = Math.min(maxRest, Math.max(0.125, from.duration));
    if (rest > phraseRest + epsilon) continue;

    const overlap = Math.min(overlapBeats, to.duration / 2, (nextStart - to.start) / 2);
    from.duration = Math.max(from.duration, to.start + overlap - from.start);
    to.legato = true;
  }
}

/** Derive a clip’s playable MIDI notes in beats without changing the recording. */
export function arrangeClip(clip, track, { bpm = 96 } = {}) {
  const step = QUANTIZE_DIVISIONS.includes(clip.quantize) ? 4 / clip.quantize : undefined;
  const autoGlide = track.autoGlide && !trackMeta[track.instrument]?.drum && !track.percussion;
  const timeline = makeTempoTimeline(clip.tempoMap, clip.recordedBpm || bpm);
  const entries = clip.notes.flatMap((source) => {
    const shifted = rebaseRecordingNote(source, timeline, clip.notesOffset ?? 0, clip.audioOffset ?? 0);
    if (!shifted) return [];
    let note = step ? quantizedNote(shifted, clip, step) : shifted;
    if (track.perfectTune && !trackMeta[track.instrument]?.drum && !track.percussion) {
      note = tuneNote(note);
    }
    return [{ source, note }];
  });

  entries.sort((first, second) => first.note.start - second.note.start);
  if (autoGlide) {
    const sourceOrder = [...entries].sort((first, second) => first.source.start - second.source.start);
    markPolyphony(sourceOrder, 'source');
    // A chord remains polyphonic even when strum spreads its note onsets.
    markPolyphony(entries, 'note');
  }

  const notes = entries.map(({ note }) => note);
  const timed = applyTimingExpression(notes, { start: clip.start, length: clip.length, bpm, expression: clip.expression });
  if (timed !== notes) {
    entries.forEach((entry, index) => { entry.note = timed[index]; });
    entries.sort((first, second) => first.note.start - second.note.start);
    if (autoGlide) markPolyphony(entries, 'note');
  }
  if (autoGlide) {
    addLegato(entries, step);
  }
  return entries.map(({ note }) => note);
}
