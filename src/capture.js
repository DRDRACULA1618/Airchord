const recordingTypes = [
  'audio/webm;codecs=opus',
  'audio/mp4',
  'audio/ogg;codecs=opus',
];

function newAudioContext() {
  const AudioContext = globalThis.AudioContext || globalThis.webkitAudioContext;
  return AudioContext ? new AudioContext() : null;
}

function makeRecorder(stream) {
  const type = recordingTypes.find((value) => MediaRecorder.isTypeSupported?.(value));
  if (type) {
    try {
      return new MediaRecorder(stream, { mimeType: type });
    } catch {
      // Some browsers can only record with their default settings.
    }
  }
  return new MediaRecorder(stream);
}

function stopTracks(stream) {
  stream?.getTracks().forEach((track) => track.stop());
}

function audioConstraints(echoCancellation) {
  return {
    channelCount: { ideal: 1 },
    echoCancellation: { ideal: Boolean(echoCancellation) },
    noiseSuppression: { ideal: false },
    autoGainControl: { ideal: false },
  };
}

function disconnectWaveform(recording) {
  recording.source?.disconnect();
  recording.analyser?.disconnect();
  recording.silence?.disconnect();
  recording.analyser = null;
}

function connectWaveform(recording, context) {
  if (!context || context.state === 'closed') return;

  try {
    recording.source = context.createMediaStreamSource(recording.stream);
    recording.analyser = context.createAnalyser();
    recording.analyser.fftSize = 512;
    recording.source.connect(recording.analyser);

    // Keep the graph active without routing the microphone to the speakers.
    recording.silence = context.createGain();
    recording.silence.gain.value = 0;
    recording.analyser.connect(recording.silence);
    recording.silence.connect(context.destination);
    recording.samples = new Float32Array(recording.analyser.fftSize);
  } catch {
    disconnectWaveform(recording);
  }
}

export function createVoiceCapture({ audioContext } = {}) {
  let active = null;
  let prepared = null;
  let prepareRequest = 0;
  let ownContext = null;
  let starting = null;
  let disposed = false;

  function release(recording) {
    disconnectWaveform(recording);
    stopTracks(recording.stream);
  }

  async function prepare({ echoCancellation = false } = {}) {
    if (disposed) throw new Error('Le microphone a été déconnecté.');
    if (starting || active || prepared) throw new Error('Un enregistrement est déjà en cours.');
    if (!globalThis.navigator?.mediaDevices?.getUserMedia || !globalThis.MediaRecorder) {
      throw new Error('Le microphone nécessite une page HTTPS et un navigateur compatible.');
    }
    const pending = { kind: 'prepare' };
    starting = pending;
    const request = ++prepareRequest;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints(echoCancellation) });
      if (disposed || request !== prepareRequest) {
        stopTracks(stream);
        throw new DOMException('Décompte annulé.', 'AbortError');
      }
      prepared = stream;
    } finally {
      if (starting === pending) starting = null;
    }
  }

  function cancelPreparation() {
    prepareRequest += 1;
    if (starting?.kind === 'prepare') starting = null;
    stopTracks(prepared);
    prepared = null;
  }

  async function start({ onChunk, echoCancellation = false } = {}) {
    if (disposed) throw new Error('Le microphone a été déconnecté.');
    if (starting || (active && active.recorder.state !== 'inactive')) {
      throw new Error('Un enregistrement est déjà en cours.');
    }
    if (!globalThis.navigator?.mediaDevices?.getUserMedia || !globalThis.MediaRecorder) {
      throw new Error('Le microphone nécessite une page HTTPS et un navigateur compatible.');
    }

    const pending = { kind: 'record' };
    starting = pending;
    let stream;
    let recording;
    try {
      let context;
      try {
        context = typeof audioContext === 'function' ? audioContext() : audioContext;
        if (!context) {
          ownContext ??= newAudioContext();
          context = ownContext;
        }
        if (context?.state === 'suspended') void context.resume().catch(() => {});
      } catch {
        // Recording can continue if previewing the waveform is unavailable.
      }

      if (prepared) {
        stream = prepared;
        prepared = null;
      } else {
        stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints(echoCancellation) });
      }
      if (disposed) throw new Error('Le microphone a été déconnecté.');

      const recorder = makeRecorder(stream);
      const chunks = [];
      recording = { recorder, stream, constraintUpdate: Promise.resolve() };
      recording.outcome = new Promise((resolve) => {
        recorder.addEventListener('dataavailable', ({ data }) => {
          if (!data.size) return;
          const index = chunks.length;
          chunks.push(data);
          onChunk?.(data, { index, mimeType: data.type || recorder.mimeType });
        });
        recorder.addEventListener('stop', () => {
          release(recording);
          const type = recorder.mimeType || chunks[0]?.type || '';
          const blob = new Blob(chunks, { type });
          resolve({ blob });
        }, { once: true });
        recorder.addEventListener('error', (event) => {
          release(recording);
          resolve({ error: event.error || new Error('Le microphone a interrompu l’enregistrement.') });
        }, { once: true });
      });

      const startedAt = context?.currentTime;
      let inputLatency = 0;
      try { inputLatency = stream.getAudioTracks()[0]?.getSettings?.().latency ?? 0; } catch { /* Optional browser estimate. */ }
      recorder.start(250);
      active = recording;
      connectWaveform(recording, context);
      return { startedAt, inputLatency };
    } catch (error) {
      if (recording) release(recording);
      else stopTracks(stream);
      throw error;
    } finally {
      if (starting === pending) starting = null;
    }
  }

  async function stop() {
    const recording = active;
    if (!recording) throw new Error('Aucun enregistrement en cours.');

    try {
      if (recording.recorder.state !== 'inactive') recording.recorder.stop();
      const { blob, error } = await recording.outcome;
      if (error) throw error;
      if (!blob.size) throw new Error('Le microphone n’a capté aucun son.');
      return blob;
    } finally {
      release(recording);
      if (active === recording) active = null;
    }
  }

  function setEchoCancellation(enabled) {
    const recording = active;
    const track = recording?.stream.getAudioTracks()[0];
    if (!track?.applyConstraints) return Promise.resolve(false);
    const supported = navigator.mediaDevices.getSupportedConstraints?.();
    if (supported && !supported.echoCancellation) return Promise.resolve(false);

    const requested = Boolean(enabled);
    const update = recording.constraintUpdate.then(async () => {
      if (recording !== active || recording.recorder.state === 'inactive' || track.readyState === 'ended') return false;
      try {
        await track.applyConstraints({
          ...track.getConstraints?.(),
          ...audioConstraints(requested),
          echoCancellation: { exact: requested },
        });
        return recording === active && track.readyState !== 'ended' &&
          (track.getSettings?.().echoCancellation ?? requested) === requested;
      } catch {
        // The existing recording continues if the input device cannot be reconfigured.
        return false;
      }
    });
    recording.constraintUpdate = update;
    return update;
  }

  return {
    prepare,
    cancelPreparation,
    start,
    stop,
    setEchoCancellation,
    get recording() {
      return Boolean(active && active.recorder.state !== 'inactive');
    },
    getWaveform() {
      if (!active?.analyser) return null;
      active.analyser.getFloatTimeDomainData(active.samples);
      return active.samples;
    },
    dispose() {
      disposed = true;
      cancelPreparation();
      if (active) {
        release(active);
        active = null;
      }
      if (ownContext && ownContext.state !== 'closed') void ownContext.close().catch(() => {});
    },
  };
}

export async function decodeAudio(blob, audioContext) {
  const context = audioContext || newAudioContext();
  if (!context) throw new Error('Le navigateur ne peut pas décoder les fichiers audio.');

  try {
    const bytes = await blob.arrayBuffer();
    return await new Promise((resolve, reject) => {
      context.decodeAudioData(bytes, resolve, reject);
    });
  } finally {
    if (!audioContext && context.state !== 'closed') void context.close().catch(() => {});
  }
}
