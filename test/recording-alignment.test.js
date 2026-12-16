import test from 'node:test';
import assert from 'node:assert/strict';
import { arrangeClip } from '../src/arrangement.js';
import { recordingSections } from '../src/tempo-map.js';

test('adjusting an existing recording moves audio and MIDI without changing the saved notes', () => {
  const clip = { start: 0, length: 4, recordedBpm: 120, audioOffset: 0.1,
    notes: [{ pitch: 60, start: 1, duration: 1, velocity: 90, bends: [{ time: 0, semitones: 0 }, { time: 0.5, semitones: 3 }] }] };
  const original = structuredClone(clip.notes);
  const track = { instrument: 'soft-lead' };
  const [note] = arrangeClip(clip, track, { bpm: 120 });
  const [audio] = recordingSections(clip, { duration: 2 }, 120);
  assert.ok(Math.abs(note.start - 0.8) < 1e-9);
  assert.equal(audio.sourceOffset, 0.1);
  assert.equal(note.bends.at(-1).semitones, 3);
  assert.deepEqual(clip.notes, original);
  clip.audioOffset = 0;
  assert.equal(arrangeClip(clip, track, { bpm: 120 })[0].start, 1);
});

test('edited notes retain their timing when the recorded offset is subsequently adjusted', () => {
  const clip = { start: 0, length: 4, recordedBpm: 120, notesOffset: 0.1, audioOffset: 0.2,
    notes: [{ pitch: 64, start: 1, duration: 1, velocity: 90 }] };
  const [note] = arrangeClip(clip, { instrument: 'soft-lead' }, { bpm: 120 });
  assert.ok(Math.abs(note.start - 0.8) < 1e-9);
  assert.equal(clip.notes[0].start, 1);
});
