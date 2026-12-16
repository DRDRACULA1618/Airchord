import test from 'node:test';
import assert from 'node:assert/strict';
import { createVoiceCapture } from '../src/capture.js';

test('a canceled microphone request cannot cancel the next recording preparation', async () => {
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousRecorder = globalThis.MediaRecorder;
  const requests = [];
  const streams = Array.from({ length: 2 }, () => {
    const track = { stopped: false, stop() { this.stopped = true; } };
    return { track, getTracks: () => [track] };
  });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    mediaDevices: { getUserMedia: () => new Promise((resolve) => requests.push(resolve)) },
  } });
  globalThis.MediaRecorder = class {};
  const capture = createVoiceCapture();
  try {
    const first = capture.prepare();
    capture.cancelPreparation();
    const second = capture.prepare();
    assert.equal(requests.length, 2);
    requests[1](streams[1]);
    await second;
    requests[0](streams[0]);
    await assert.rejects(first, { name: 'AbortError' });
    assert.equal(streams[0].track.stopped, true);
    assert.equal(streams[1].track.stopped, false);
    capture.cancelPreparation();
    assert.equal(streams[1].track.stopped, true);
  } finally {
    capture.dispose();
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    if (previousRecorder) globalThis.MediaRecorder = previousRecorder;
    else delete globalThis.MediaRecorder;
  }
});
