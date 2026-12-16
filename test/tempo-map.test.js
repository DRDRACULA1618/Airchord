import test from 'node:test';
import assert from 'node:assert/strict';
import { beatsAtTime, makeTempoTimeline, rebaseRecordingNote, recordingSections, timeAtBeat } from '../src/tempo-map.js';

test('recording beat positions follow changes of tempo', () => {
  const timeline = makeTempoTimeline([
    { time: 0, bpm: 120 },
    { time: 1, bpm: 60 },
    { time: 2, bpm: 180 },
  ], 96);

  assert.equal(beatsAtTime(timeline, 0.5), 1);
  assert.equal(beatsAtTime(timeline, 1.5), 2.5);
  assert.equal(beatsAtTime(timeline, 3), 6);

  const sections = recordingSections({ start: 4, recordedBpm: 120, tempoMap: timeline }, { duration: 3 }, 120);
  assert.deepEqual(sections.map(({ start, rate, sourceOffset, sourceDuration }) => ({ start, rate, sourceOffset, sourceDuration })), [
    { start: 2, rate: 1, sourceOffset: 0, sourceDuration: 1 },
    { start: 3, rate: 2, sourceOffset: 1, sourceDuration: 1 },
    { start: 3.5, rate: 2 / 3, sourceOffset: 2, sourceDuration: 1 },
  ]);
});

test('recordings without tempo changes retain their source tempo', () => {
  const timeline = makeTempoTimeline(undefined, 90);
  assert.equal(beatsAtTime(timeline, 2), 3);
  const [section] = recordingSections({ start: 0, recordedBpm: 90 }, { duration: 2 }, 120);
  assert.equal(section.rate, 120 / 90);
  assert.equal(section.sourceDuration, 2);
});

test('audio and MIDI advance together without changing the original recording or its glide', () => {
  const timeline = makeTempoTimeline([{ time: 0, bpm: 120 }, { time: 1, bpm: 60 }], 120);
  const note = { pitch: 60, start: 1, duration: 2, bends: [{ time: 0, semitones: 0 }, { time: 1, semitones: 4 }] };
  const moved = rebaseRecordingNote(note, timeline, 0, 0.2);
  assert.ok(Math.abs(timeAtBeat(timeline, moved.start) - 0.3) < 1e-9);
  assert.ok(Math.abs(timeAtBeat(timeline, moved.start + moved.duration) - 1.8) < 1e-9);
  assert.equal(moved.bends.at(-1).semitones, 4);
  assert.equal(note.start, 1);
  const sections = recordingSections({ start: 0, recordedBpm: 120, tempoMap: timeline, audioOffset: 0.2 }, { duration: 3 }, 120);
  assert.equal(sections[0].sourceOffset, 0.2);
  assert.ok(Math.abs(sections.at(-1).sourceOffset - 1.2) < 1e-9);
});

test('late correction can be reversed and early takes can be delayed', () => {
  const timeline = makeTempoTimeline(undefined, 120);
  const note = { pitch: 60, start: 0.2, duration: 1, bends: [{ time: 0, semitones: 0 }, { time: 1, semitones: 2 }] };
  const clipped = rebaseRecordingNote(note, timeline, 0, 0.2);
  assert.equal(clipped.start, 0);
  assert.ok(clipped.bends[0].semitones > 0 && clipped.bends[0].semitones < 2);
  const delayed = rebaseRecordingNote(note, timeline, 0, -0.1);
  assert.ok(Math.abs(delayed.start - 0.4) < 1e-9);
  const [section] = recordingSections({ start: 0, recordedBpm: 120, audioOffset: -0.1 }, { duration: 1 }, 120);
  assert.equal(section.start, 0.1);
  assert.equal(section.sourceOffset, 0);
});
