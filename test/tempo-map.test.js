import test from 'node:test';
import assert from 'node:assert/strict';
import { beatsAtTime, makeTempoTimeline, recordingSections } from '../src/tempo-map.js';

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
