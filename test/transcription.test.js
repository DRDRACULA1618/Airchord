import test from 'node:test';
import assert from 'node:assert/strict';
import { transcribeVoice } from '../src/transcription.js';

const rate = 24_000;

function audio(seconds, sample) {
  const data = Float32Array.from({ length: Math.floor(rate * seconds) }, (_, index) => sample(index / rate));
  return { sampleRate: rate, length: data.length, numberOfChannels: 1, getChannelData: () => data };
}

test('voice detection filters low background rumble and retains a glide', () => {
  let seed = 15171;
  let phase = 0;
  const buffer = audio(4.2, (time) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const noise = seed / 4294967296 * 2 - 1;
    let hz = 0;
    let amplitude = 0;
    if (time >= 0.7 && time < 1.3) [hz, amplitude] = [261.63, 0.3];
    if (time >= 1.55 && time < 2.12) [hz, amplitude] = [329.63, 0.26];
    if (time >= 2.4 && time < 3.35) {
      hz = 392 * 2 ** (Math.min(1, (time - 2.4) / 0.3) * 5 / 12);
      amplitude = 0.27;
    }
    if (hz) phase += 2 * Math.PI * hz / rate;
    const envelope = hz ? Math.min(1, (time % 0.6) * 30 + 0.15) : 0;
    const voice = amplitude * envelope * (Math.sin(phase) + 0.25 * Math.sin(2 * phase));
    const rumble = 0.035 * Math.sin(2 * Math.PI * 110 * time) + 0.008 * noise;
    const hitTime = time % 0.5;
    const click = hitTime < 0.06 ? 0.1 * Math.exp(-hitTime * 75) * (Math.sin(2 * Math.PI * 660 * hitTime) + 0.7 * noise) : 0;
    return voice + rumble + click;
  });
  const notes = transcribeVoice(buffer);
  assert.ok(notes.length >= 3 && notes.length <= 5, `Unexpected notes: ${JSON.stringify(notes.map(({ pitch }) => pitch))}`);
  assert.equal(notes[0].pitch, 60);
  assert.equal(notes[1].pitch, 64);
  assert.ok(notes.every(({ pitch }) => pitch >= 59), 'The low background should not be transcribed as a separate note');
  assert.ok(notes.some(({ bends }) => Math.max(...bends.map(({ semitones }) => semitones)) -
    Math.min(...bends.map(({ semitones }) => semitones)) > 3.5), 'The glide should retain its pitch movement');
});

test('quiet singing is detected and silence does not create notes', () => {
  assert.deepEqual(transcribeVoice(audio(1, () => 0)), []);
  const soft = audio(1, (time) => time > 0.2 && time < 0.8 ? 0.018 * Math.sin(2 * Math.PI * 261.63 * time) : 0);
  const notes = transcribeVoice(soft);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].pitch, 60);
});
