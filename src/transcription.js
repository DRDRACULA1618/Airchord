import { isDrumPitch, trackMeta } from './demo.js';

const MIN_VOICE_HZ = 55;
const MAX_VOICE_HZ = 1100;
const ANALYSIS_RATE = 8000;
const FRAME_STEP = 0.01;
const MIN_NOTE_DURATION = 0.045;
const STABLE_FRAMES = 4;
const MIN_HIT_SPACING = 0.08;
const TICKS_PER_QUARTER = 480;
const DRUM_CHANNEL = 9;
const MAX_BEND_RANGE = 48;

const MIDI_INSTRUMENTS = {
  pad: { program: 89 },
  'soft-lead': { program: 80 },
  'hard-lead': { program: 81 },
  'ride-bass': { program: 38 },
  '808': { program: 39 },
  clap: { drumPitch: 39 },
  snare: { drumPitch: 38 },
  kick: { drumPitch: 36 },
};

const PITCH_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

export function pitchToName(pitch) {
  const midi = clamp(Math.round(pitch), 0, 127);
  return `${PITCH_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
}

function downsampleAudio(audioBuffer) {
  const stride = Math.max(1, Math.round(audioBuffer.sampleRate / ANALYSIS_RATE));
  const sampleRate = audioBuffer.sampleRate / stride;
  const samples = new Float32Array(Math.ceil(audioBuffer.length / stride));

  for (let channel = 0; channel < audioBuffer.numberOfChannels; channel += 1) {
    const input = audioBuffer.getChannelData(channel);

    for (let index = 0; index < samples.length; index += 1) {
      const start = index * stride;
      const end = Math.min(start + stride, input.length);
      let sum = 0;

      for (let sample = start; sample < end; sample += 1) {
        sum += input[sample];
      }

      samples[index] += sum / ((end - start) * audioBuffer.numberOfChannels);
    }
  }

  return { samples, sampleRate };
}

function frameRms(samples, start, length) {
  let sum = 0;
  let squaredSum = 0;

  for (let index = start; index < start + length; index += 1) {
    sum += samples[index];
    squaredSum += samples[index] ** 2;
  }

  return Math.sqrt(Math.max(0, squaredSum / length - (sum / length) ** 2));
}

// YIN estimates the period by comparing a signal with delayed copies of itself.
function estimatePeriod(samples, start, length, minLag, maxLag) {
  let totalDifference = 0;
  let left = 1;
  let middle = 1;
  let bestDifference = 0.24;
  let bestPeriod = null;
  const end = start + length;

  for (let lag = 1; lag <= maxLag + 1; lag += 1) {
    let difference = 0;

    for (let index = start; index < end; index += 1) {
      const delta = samples[index] - samples[index + lag];
      difference += delta * delta;
    }

    totalDifference += difference;
    const right = totalDifference ? (difference * lag) / totalDifference : 1;

    if (lag > minLag && middle <= left && middle < right && middle < bestDifference) {
      const adjustment = (left - right) / (2 * (left - 2 * middle + right));
      const period = lag - 1 + adjustment;

      if (middle <= 0.15) return period;

      bestDifference = middle;
      bestPeriod = period;
    }

    left = middle;
    middle = right;
  }

  return bestPeriod;
}

function analyzeFrames(samples, sampleRate, duration) {
  const comparisonLength = Math.round(sampleRate * 0.023);
  const minLag = Math.floor(sampleRate / MAX_VOICE_HZ);
  const maxLag = Math.ceil(sampleRate / MIN_VOICE_HZ);
  const frameLength = comparisonLength + maxLag + 1;
  const hop = Math.round(sampleRate * FRAME_STEP);
  const frames = [];
  let peakRms = 0;

  if (samples.length < frameLength) return { frames, peakRms };

  for (let center = 0; center / sampleRate < duration; center += hop) {
    const start = clamp(center - Math.floor(frameLength / 2), 0, samples.length - frameLength);
    const rms = frameRms(samples, start, frameLength);
    peakRms = Math.max(peakRms, rms);
    frames.push({ start, time: center / sampleRate, rms, pitch: null });
  }

  // Estimate the background from the quieter parts of the take. Only use it
  // when there is a clear level difference, so a consistently soft voice is
  // still accepted.
  const levels = frames.map((frame) => frame.rms).sort((first, second) => first - second);
  const background = levels[Math.floor(levels.length * 0.2)] ?? 0;
  const adaptive = background < peakRms * 0.22 ? Math.min(background * 1.8, peakRms * 0.24) : 0;
  const silenceThreshold = Math.max(0.0025, peakRms * 0.045, adaptive);

  for (const frame of frames) {
    if (frame.rms < silenceThreshold) continue;

    const period = estimatePeriod(samples, frame.start, comparisonLength, minLag, maxLag);
    if (period === null) continue;

    const frequency = sampleRate / period;
    if (frequency >= MIN_VOICE_HZ && frequency <= MAX_VOICE_HZ) {
      frame.pitch = 69 + 12 * Math.log2(frequency / 440);
    }
  }

  return { frames, peakRms };
}

function smoothFrames(frames) {
  return frames.map((frame, index) => {
    const before = frames[index - 1]?.pitch;
    const after = frames[index + 1]?.pitch;
    if (before == null || after == null) return frame;

    if (frame.pitch === null) {
      return Math.abs(after - before) < 1.1
        ? { ...frame, pitch: (before + after) / 2 }
        : frame;
    }

    const lowest = Math.min(before, frame.pitch, after);
    const highest = Math.max(before, frame.pitch, after);
    return { ...frame, pitch: before + frame.pitch + after - lowest - highest };
  });
}

function repairShortOctaveErrors(frames) {
  const corrected = frames.map((frame) => ({ ...frame }));
  let index = 1;
  while (index < frames.length - 1) {
    const previous = frames[index - 1].pitch;
    const pitch = frames[index].pitch;
    if (previous == null || pitch == null || Math.abs(Math.abs(pitch - previous) - 12) > 1.1) {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < frames.length && end - index <= 7 &&
      frames[end].pitch != null && Math.abs(frames[end].pitch - pitch) < 2) end += 1;
    const after = frames[end]?.pitch;
    if (end - index <= 7 && after != null && Math.abs(after - previous) < 1.1) {
      const correction = pitch > previous ? -12 : 12;
      for (let frame = index; frame < end; frame += 1) corrected[frame].pitch += correction;
      index = end;
    } else {
      index += 1;
    }
  }
  return corrected;
}

function stablePitch(frames, index, end) {
  if (index + STABLE_FRAMES > end) return null;

  const pitches = frames.slice(index, index + STABLE_FRAMES).map((frame) => frame.pitch);
  const lowest = Math.min(...pitches);
  const highest = Math.max(...pitches);
  if (highest - lowest > 0.60 || Math.abs(pitches.at(-1) - pitches[0]) > 0.40) return null;

  return pitches.reduce((total, pitch) => total + pitch, 0) / pitches.length;
}

function makeNote(frames, first, end, pitch, audioDuration, peakRms) {
  const start = Math.max(0, frames[first].time - FRAME_STEP / 2);
  const endTime = Math.min(audioDuration, frames[end - 1].time + FRAME_STEP / 2);
  const duration = endTime - start;
  if (duration < MIN_NOTE_DURATION) return null;

  const bends = [];
  let totalRms = 0;

  for (let index = first; index < end; index += 1) {
    const frame = frames[index];
    totalRms += frame.rms;

    const semitones = Math.round((frame.pitch - pitch) * 100) / 100;
    const previous = bends.at(-1);
    const time = index === first ? 0 : frame.time - start;

    if (!previous || (time - previous.time >= 0.018 && Math.abs(semitones - previous.semitones) >= 0.055)) {
      bends.push({ time, semitones });
    }
  }

  const relativeVolume = totalRms / ((end - first) * peakRms);
  const velocity = Math.round(48 + 65 * Math.sqrt(relativeVolume));
  return { pitch, start, duration, velocity, bends };
}

function segmentPhrase(frames, start, end, duration, peakRms, notes) {
  let first = start;
  let pitch = Math.round(stablePitch(frames, first, end) ?? frames[first].pitch);

  for (let index = start + STABLE_FRAMES + 1; index + STABLE_FRAMES < end; index += 1) {
    if (Math.abs(frames[index].pitch - pitch) < 0.73) continue;

    const nextPitch = stablePitch(frames, index, end);
    if (nextPitch === null || Math.abs(nextPitch - pitch) < 0.73) continue;

    const note = makeNote(frames, first, index, pitch, duration, peakRms);
    if (note) notes.push(note);

    first = index;
    pitch = Math.round(nextPitch);
    index += STABLE_FRAMES - 1;
  }

  const note = makeNote(frames, first, end, pitch, duration, peakRms);
  if (note) notes.push(note);
}

/**
 * Transcribe one sung, hummed, or whistled melody from a decoded AudioBuffer.
 * Note and bend times are in seconds. Bend time is relative to its note onset.
 */
export function transcribeVoice(audioBuffer) {
  const { samples, sampleRate } = downsampleAudio(audioBuffer);
  const duration = audioBuffer.length / audioBuffer.sampleRate;
  const { frames, peakRms } = analyzeFrames(samples, sampleRate, duration);
  const smoothed = repairShortOctaveErrors(smoothFrames(frames));
  const notes = [];
  let start = null;

  for (let index = 0; index <= smoothed.length; index += 1) {
    if (smoothed[index]?.pitch != null) {
      start ??= index;
    } else if (start !== null) {
      segmentPhrase(smoothed, start, index, duration, peakRms, notes);
      start = null;
    }
  }

  return notes;
}

function rhythmFrames(samples, sampleRate) {
  const length = Math.round(sampleRate * 0.012);
  const halfWindow = Math.floor(length / 2);
  const hop = Math.max(1, Math.round(sampleRate * 0.005));
  const frames = [];

  for (let center = 0; center < samples.length; center += hop) {
    const start = Math.max(0, center - halfWindow);
    const end = Math.min(samples.length, center + halfWindow);
    let squaredFlux = 0;

    for (let index = start + 1; index < end; index += 1) {
      const difference = samples[index] - samples[index - 1];
      squaredFlux += difference * difference;
    }

    const rms = frameRms(samples, start, end - start);
    const transient = Math.sqrt(squaredFlux / (end - start));
    frames.push({ time: center / sampleRate, level: Math.max(rms, 0.75 * transient) });
  }

  return frames;
}

/**
 * Transcribe percussive mouth sounds as timed hits of one chosen MIDI drum.
 */
export function transcribeRhythm(audioBuffer, pitch) {
  const { samples, sampleRate } = downsampleAudio(audioBuffer);
  const frames = rhythmFrames(samples, sampleRate);
  const duration = audioBuffer.length / audioBuffer.sampleRate;
  const levels = frames.map((frame) => frame.level).sort((a, b) => a - b);
  const background = levels[Math.floor(levels.length * 0.2)] ?? 0;
  const peak = levels.at(-1) ?? 0;
  const gate = Math.max(0.004, background * 1.85, peak * 0.075);
  const hits = [];
  let envelope = background;
  let previousLevel = background;
  let armed = true;

  for (const { time, level } of frames) {
    const previousHit = hits.at(-1);
    if (previousHit && level < Math.max(gate, previousHit.peak * 0.5)) armed = true;

    const spaced = !previousHit || time - previousHit.start >= MIN_HIT_SPACING;
    const rising = level > envelope * 1.45 && level > previousLevel * 1.10;

    if (armed && spaced && level >= gate && rising) {
      hits.push({ start: time, peak: level });
      armed = false;
    } else if (previousHit && time - previousHit.start <= 0.06) {
      previousHit.peak = Math.max(previousHit.peak, level);
    }

    envelope += (level - envelope) * (level > envelope ? 0.06 : 0.25);
    previousLevel = level;
  }

  return hits.map((hit, index) => ({
    pitch,
    start: hit.start,
    duration: Math.min(0.12, (hits[index + 1]?.start ?? duration) - hit.start),
    velocity: Math.round(48 + 75 * Math.sqrt(hit.peak / peak)),
    bends: [],
  }));
}

function variableLength(value) {
  const bytes = [value & 0x7f];
  let remainder = value >>> 7;

  while (remainder) {
    bytes.unshift((remainder & 0x7f) | 0x80);
    remainder >>>= 7;
  }

  return bytes;
}

function midiChunk(tag, payload) {
  const bytes = new Uint8Array(payload.length + 8);
  bytes.set(new TextEncoder().encode(tag));
  new DataView(bytes.buffer).setUint32(4, payload.length);
  bytes.set(payload, 8);
  return bytes;
}

function encodeTrack(events) {
  const bytes = [];
  let currentTick = 0;

  events.sort((a, b) => a.tick - b.tick || a.priority - b.priority);

  for (const { tick, data } of events) {
    bytes.push(...variableLength(tick - currentTick), ...data);
    currentTick = tick;
  }

  bytes.push(0x00, 0xff, 0x2f, 0x00);
  return midiChunk('MTrk', bytes);
}

function semitonesFor(bend, note) {
  return bend.semitones ?? bend.pitch - note.pitch;
}

function pitchBend(channel, semitones, range) {
  const value = clamp(Math.round(8192 + (8192 * semitones) / range), 0, 16383);
  return [0xe0 | channel, value & 0x7f, value >> 7];
}

function pitchBendRange(channel, range) {
  const control = 0xb0 | channel;
  return [
    [control, 101, 0],
    [control, 100, 0],
    [control, 6, range],
    [control, 38, 0],
    [control, 101, 127],
    [control, 100, 127],
  ];
}

function midiInstrument(track) {
  const instrument = track.instrument ?? track.instrumentId ?? track.id;
  if (instrument === 'drum-sample') {
    const drumPitch = isDrumPitch(track.drumPitch) ? track.drumPitch : trackMeta[instrument].drumPitch;
    return { drumPitch, percussion: true };
  }
  return MIDI_INSTRUMENTS[instrument] ?? {};
}

function isPercussionTrack(track) {
  const instrument = midiInstrument(track);
  return instrument.percussion === true || (track.percussion ?? instrument.drumPitch !== undefined);
}

function usePortamento(track) {
  return Boolean(track.portamento ?? track.glide);
}

function midiNote(note, drumPitch, toTick) {
  const startTick = Math.min(toTick(note.start), 0x0ffffffe);
  const end = note.start + note.duration;
  const endTick = Math.max(startTick + 1, toTick(end));
  const bends = [];

  for (const bend of note.bends ?? []) {
    const semitones = semitonesFor(bend, note);
    if (!Number.isFinite(bend.time) || !Number.isFinite(semitones)) continue;

    const tick = clamp(toTick(note.start + bend.time), startTick, endTick - 1);
    bends.push({ tick, semitones });
  }

  return {
    pitch: clamp(Math.round(drumPitch ?? note.pitch), 0, 127),
    velocity: clamp(Math.round(note.velocity ?? 100), 1, 127),
    start: note.start,
    end,
    startTick,
    endTick,
    legato: note.legato === true,
    bends,
  };
}

function maximumBend(notes) {
  let maximum = 0;
  for (const note of notes) {
    for (const { semitones } of note.bends) maximum = Math.max(maximum, Math.abs(semitones));
  }
  return maximum;
}

function overlappingNotes(notes) {
  const sorted = [...notes].sort((a, b) => a.startTick - b.startTick || a.start - b.start);
  const groups = [];
  let endTick = -1;
  let end = -Infinity;

  for (const note of sorted) {
    if (note.startTick >= endTick && note.start >= end) {
      groups.push([]);
      end = note.end;
      endTick = note.endTick;
    }

    groups.at(-1).push(note);
    end = Math.max(end, note.end);
    endTick = Math.max(endTick, note.endTick);
  }

  return groups;
}

function isLegatoChain(notes) {
  return notes.every((note, index) => {
    if (index === 0) return true;

    const previous = notes[index - 1];
    const earlier = notes[index - 2];
    return note.legato && note.startTick > previous.startTick && note.start < previous.end &&
      note.end > previous.end &&
      (!earlier || (note.startTick >= earlier.endTick && note.start >= earlier.end));
  });
}

function bendCurve(note) {
  const bends = new Map([[note.startTick, 0]]);
  for (const { tick, semitones } of note.bends) bends.set(tick, semitones);
  const points = [...bends].sort(([a], [b]) => a - b);
  let index = 0;

  return (tick) => {
    while (index + 1 < points.length && points[index + 1][0] <= tick) index += 1;
    const [leftTick, left] = points[index];
    const [rightTick, right] = points[index + 1] ?? points[index];
    if (leftTick === rightTick) return left;
    return left + ((right - left) * (tick - leftTick)) / (rightTick - leftTick);
  };
}

function mergeLegatoChain(notes, glideTicks, stepTicks) {
  const first = notes[0];
  const endTick = notes.reduce((end, note) => Math.max(end, note.endTick), first.endTick);
  const bends = [];
  let outgoingPitch = first.pitch;

  for (const [index, note] of notes.entries()) {
    const start = note.startTick;
    const end = notes[index + 1]?.startTick ?? endTick;
    const slideEnd = index === 0 ? start : Math.min(start + glideTicks, end);
    const slideDuration = slideEnd - start;
    const sourcePitch = outgoingPitch;
    const offsetAt = bendCurve(note);
    const points = new Set([start, end - 1]);

    if (slideEnd < end) points.add(slideEnd);
    for (let tick = start + stepTicks; tick < slideEnd; tick += stepTicks) points.add(tick);
    for (const { tick } of note.bends) {
      if (tick < end) points.add(tick);
    }

    const pitchAt = (tick) => {
      const destination = note.pitch + offsetAt(tick);
      const progress = slideDuration ? Math.min(1, (tick - start) / slideDuration) : 1;
      return sourcePitch + (destination - sourcePitch) * progress;
    };

    for (const tick of [...points].sort((a, b) => a - b)) {
      const semitones = pitchAt(tick) - first.pitch;
      if (semitones !== bends.at(-1)?.semitones) bends.push({ tick, semitones });
    }
    outgoingPitch = pitchAt(end);
  }

  return { ...first, endTick, bends, automatic: true };
}

function autoGlideNotes(notes, glideTime, ticksPerSecond, manualGlide) {
  const duration = Number.isFinite(glideTime) ? clamp(glideTime, 0.01, 0.6) : 0.115;
  const glideTicks = Math.max(1, Math.round(duration * ticksPerSecond));
  const stepTicks = Math.max(1, Math.round(0.012 * ticksPerSecond));
  const automatic = [];

  for (const group of overlappingNotes(notes)) {
    if (group.length === 1 && manualGlide) {
      automatic.push(group[0]);
      continue;
    }

    if (group.length > 1 && isLegatoChain(group)) {
      const sustained = mergeLegatoChain(group, glideTicks, stepTicks);
      if (maximumBend([sustained]) <= MAX_BEND_RANGE) {
        automatic.push(sustained);
        continue;
      }
    }

    // Pitch bend affects every sounding note on the MIDI channel.
    for (const note of group) automatic.push({ ...note, bends: [] });
  }

  return automatic;
}

function midiTrack(track, trackIndex, channel, ticksPerSecond, allowAutoGlide) {
  const instrument = midiInstrument(track);
  const isPercussion = isPercussionTrack(track);
  const glide = !isPercussion && usePortamento(track);
  // Pitch bends affect all notes on a MIDI channel, so do not add tuning bends
  // when another track shares that channel.
  const perfectTune = !isPercussion && allowAutoGlide && track.perfectTune === true;
  const autoGlide = allowAutoGlide && track.autoGlide === true;
  const toTick = (seconds) => clamp(Math.round(seconds * ticksPerSecond), 0, 0x0fffffff);
  const notes = (track.notes ?? []).filter((note) => (
    Number.isFinite(note.pitch) &&
    Number.isFinite(note.start) &&
    Number.isFinite(note.duration) &&
    note.duration > 0
  )).map((note) => midiNote(note, isPercussion ? instrument.drumPitch : undefined, toTick));
  let arranged = autoGlide
    ? autoGlideNotes(notes, track.glideTime, ticksPerSecond, glide || perfectTune)
    : notes;
  if (perfectTune && !glide && !autoGlide) {
    arranged = overlappingNotes(arranged).flatMap((group) =>
      group.length === 1 ? group : group.map((note) => ({ ...note, bends: [] })));
  }
  const trackName = new TextEncoder().encode(track.name || `Piste ${trackIndex + 1}`);
  const events = [{ tick: 0, priority: -30, data: [0xff, 0x03, ...variableLength(trackName.length), ...trackName] }];
  const largestBend = glide || autoGlide || perfectTune ? maximumBend(arranged) : 0;
  const channelPortamento = glide && maximumBend(notes) === 0;

  if (!isPercussion) {
    const program = clamp(Math.round(track.program ?? instrument.program ?? 0), 0, 127);
    events.push({ tick: 0, priority: -29, data: [0xc0 | channel, program] });
  }

  const control = 0xb0 | channel;
  if (channelPortamento) {
    events.push({ tick: 0, priority: -22, data: [control, 5, 30] });
    events.push({ tick: 0, priority: -21, data: [control, 65, 127] });
  }

  const bendRange = clamp(Math.ceil(largestBend), 2, MAX_BEND_RANGE);

  if (largestBend > 0) {
    for (const [index, data] of pitchBendRange(channel, bendRange).entries()) {
      events.push({ tick: 0, priority: -28 + index, data });
    }
  }

  for (const { pitch, velocity, startTick, endTick, bends, automatic } of arranged) {
    events.push({ tick: startTick, priority: 0, data: [0x90 | channel, pitch, velocity] });
    events.push({ tick: endTick, priority: -10, data: [0x80 | channel, pitch, 0] });

    if (automatic && channelPortamento) {
      events.push({ tick: startTick, priority: -2, data: [control, 65, 0] });
      events.push({ tick: endTick, priority: -8, data: [control, 65, 127] });
    }

    if (largestBend === 0 || !bends.length) continue;
    for (const { tick, semitones } of bends) {
      events.push({ tick, priority: -1, data: pitchBend(channel, semitones, bendRange) });
    }

    events.push({ tick: endTick, priority: -9, data: pitchBend(channel, 0, bendRange) });
  }

  return encodeTrack(events);
}

/**
 * Write a standard format 1 MIDI file, with a tempo track and one track per part.
 * MIDI channel and program overrides use zero-based numbers.
 */
export function createMidiFile(tracks, { tempo = 120 } = {}) {
  const bpm = clamp(Number(tempo) || 120, 20, 350);
  const microsecondsPerBeat = Math.round(60_000_000 / bpm);
  const ticksPerSecond = (TICKS_PER_QUARTER * bpm) / 60;
  const trackCount = tracks.length + 1;
  const header = midiChunk('MThd', [
    0, 1,
    trackCount >> 8, trackCount & 0xff,
    TICKS_PER_QUARTER >> 8, TICKS_PER_QUARTER & 0xff,
  ]);
  const tempoTrack = encodeTrack([{
    tick: 0,
    priority: 0,
    data: [
      0xff, 0x51, 0x03,
      microsecondsPerBeat >> 16,
      (microsecondsPerBeat >> 8) & 0xff,
      microsecondsPerBeat & 0xff,
    ],
  }]);
  const chunks = [header, tempoTrack];
  const trackChannels = [];
  const channelUse = new Map();
  let nextMelodicChannel = 0;

  for (const track of tracks) {
    let channel = DRUM_CHANNEL;

    if (!isPercussionTrack(track)) {
      channel = track.channel ?? nextMelodicChannel;
      nextMelodicChannel = (nextMelodicChannel + 1) % 16;
      if (nextMelodicChannel === DRUM_CHANNEL) nextMelodicChannel += 1;
    }

    trackChannels.push(channel);
    if (track.notes?.length) channelUse.set(channel, (channelUse.get(channel) ?? 0) + 1);
  }

  for (const [index, track] of tracks.entries()) {
    const channel = trackChannels[index];
    const allowAutoGlide = channel !== DRUM_CHANNEL && channelUse.get(channel) === 1;
    chunks.push(midiTrack(track, index, channel, ticksPerSecond, allowAutoGlide));
  }

  const file = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, 0));
  let offset = 0;

  for (const chunk of chunks) {
    file.set(chunk, offset);
    offset += chunk.length;
  }

  return file;
}
