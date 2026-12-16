// Recording times are in seconds. Beat positions accumulate across tempo changes.
export function makeTempoTimeline(changes, fallbackBpm) {
  const bpm = Number.isFinite(fallbackBpm) && fallbackBpm > 0 ? fallbackBpm : 96;
  const entries = [{ time: 0, bpm, beat: 0 }];

  for (const change of changes ?? []) {
    if (!Number.isFinite(change.time) || change.time < 0 || !Number.isFinite(change.bpm) || change.bpm <= 0) continue;
    const previous = entries.at(-1);
    if (change.time < previous.time) continue;
    if (change.time === previous.time) {
      previous.bpm = change.bpm;
      continue;
    }
    entries.push({
      time: change.time,
      bpm: change.bpm,
      beat: previous.beat + (change.time - previous.time) * previous.bpm / 60,
    });
  }
  return entries;
}

export function beatsAtTime(timeline, seconds) {
  const time = Math.max(0, seconds);
  let low = 0;
  let high = timeline.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (timeline[middle].time <= time) low = middle;
    else high = middle - 1;
  }
  const entry = timeline[low];
  return entry.beat + (time - entry.time) * entry.bpm / 60;
}

export function timeAtBeat(timeline, position) {
  const beat = Math.max(0, position);
  let low = 0;
  let high = timeline.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (timeline[middle].beat <= beat) low = middle;
    else high = middle - 1;
  }
  const entry = timeline[low];
  return entry.time + (beat - entry.beat) * 60 / entry.bpm;
}

// Reposition an already transcribed note without losing its bends. Offsets
// describe where timeline time zero falls in the original audio recording.
export function rebaseRecordingNote(note, timeline, fromOffset = 0, toOffset = 0) {
  const delta = fromOffset - toOffset;
  if (Math.abs(delta) < 1e-9) return { ...note, ...(note.bends ? { bends: note.bends.map((bend) => ({ ...bend })) } : {}) };
  const originalStart = timeAtBeat(timeline, note.start);
  const start = originalStart + delta;
  const end = timeAtBeat(timeline, note.start + note.duration) + delta;
  if (end <= 0) return null;
  const clippedStart = Math.max(0, start);
  const beatStart = beatsAtTime(timeline, clippedStart);
  const result = { ...note, start: beatStart, duration: beatsAtTime(timeline, end) - beatStart };
  if (Array.isArray(note.bends) && note.bends.length) {
    const points = note.bends.map((bend) => ({
      time: timeAtBeat(timeline, note.start + bend.time) + delta,
      value: bend.semitones ?? bend.pitch - note.pitch,
    })).filter(({ time, value }) => Number.isFinite(time) && Number.isFinite(value))
      .sort((first, second) => first.time - second.time);
    if (!points.length || points[0].time > start + 1e-9) points.unshift({ time: start, value: 0 });
    let before = points[0];
    let after = points[0];
    for (const point of points) {
      if (point.time <= clippedStart) before = point;
      else { after = point; break; }
      after = point;
    }
    const ratio = after.time > before.time ? (clippedStart - before.time) / (after.time - before.time) : 0;
    result.bends = [{ time: 0, semitones: before.value + (after.value - before.value) * ratio }];
    for (const point of points) {
      if (point.time <= clippedStart + 1e-9 || point.time > end + 1e-9) continue;
      result.bends.push({ time: beatsAtTime(timeline, point.time) - beatStart, semitones: point.value });
    }
  }
  return result;
}

export function recordingSections(clip, buffer, bpm) {
  const timeline = makeTempoTimeline(clip.tempoMap, clip.recordedBpm || bpm);
  const beat = 60 / bpm;
  const offset = Number.isFinite(clip.audioOffset) ? clip.audioOffset : 0;
  const first = Math.max(0, -offset);
  const last = Math.max(0, buffer.duration - offset);
  return timeline.flatMap((entry, index) => {
    const start = Math.max(entry.time, first);
    const end = Math.min(last, timeline[index + 1]?.time ?? last);
    if (start >= end) return [];
    return [{
      buffer,
      start: (clip.start + beatsAtTime(timeline, start)) * beat,
      rate: bpm / entry.bpm,
      sourceOffset: offset + start,
      sourceDuration: end - start,
    }];
  });
}
