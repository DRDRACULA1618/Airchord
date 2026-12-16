// Center sustained vocal notes on the nearest MIDI semitone while keeping
// the larger pitch movements that carry slides and expression.
export function tuneNote(note) {
  if (!Array.isArray(note.bends) || !note.bends.length || !(note.duration > 0)) return note;

  const points = note.bends.map((bend) => ({
    time: Math.max(0, Math.min(note.duration, bend.time)),
    value: bend.semitones ?? bend.pitch - note.pitch,
  })).filter(({ time, value }) => Number.isFinite(time) && Number.isFinite(value))
    .sort((first, second) => first.time - second.time);
  if (!points.length) return note;

  function valueAt(time) {
    let index = 0;
    while (index + 1 < points.length && points[index + 1].time < time) index += 1;
    const left = points[index];
    const right = points[index + 1];
    if (!right || time <= left.time || right.time === left.time) return left.value;
    const fraction = (time - left.time) / (right.time - left.time);
    return left.value + fraction * (right.value - left.value);
  }

  // Sampling the middle of the note makes the estimate less sensitive to
  // pitch transitions at the beginning or end of a sung note.
  const center = Array.from({ length: 11 }, (_, index) =>
    valueAt(note.duration * (0.25 + index * 0.05))).sort((first, second) => first - second)[5];

  const bends = points.map(({ time, value }) => {
    const difference = value - center;
    const movement = Math.min(1, Math.abs(difference) / 0.45);
    const corrected = difference * (0.25 + 0.75 * movement);
    return { time, semitones: Math.round(corrected * 1000) / 1000 };
  });

  return { ...note, bends };
}
