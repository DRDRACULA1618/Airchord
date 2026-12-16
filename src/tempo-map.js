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

export function recordingSections(clip, buffer, bpm) {
  const timeline = makeTempoTimeline(clip.tempoMap, clip.recordedBpm || bpm);
  const beat = 60 / bpm;
  return timeline.flatMap((entry, index) => {
    const end = Math.min(buffer.duration, timeline[index + 1]?.time ?? buffer.duration);
    if (entry.time >= end) return [];
    return [{
      buffer,
      start: (clip.start + entry.beat) * beat,
      rate: bpm / entry.bpm,
      sourceOffset: entry.time,
      sourceDuration: end - entry.time,
    }];
  });
}
