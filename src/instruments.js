const profiles = {
  pad: {
    defaultPitch: 60,
    tones: [
      { type: 'sawtooth', gain: 0.24, detune: -10, pan: -0.55 },
      { type: 'triangle', gain: 0.43, detune: 9, pan: 0.48 },
      { type: 'sine', gain: 0.27, transpose: -12 },
    ],
    filter: { start: 1950, end: 1160, time: 0.6, q: 0.65 },
    attack: 0.16, decay: 0.32, sustain: 0.73, release: 0.45, level: 0.32, preview: 0.72,
  },
  'soft-lead': {
    defaultPitch: 69,
    tones: [
      { type: 'triangle', gain: 0.67 },
      { type: 'sine', gain: 0.3, transpose: 12, detune: 3 },
    ],
    filter: { start: 2900, end: 1900, time: 0.23, q: 0.75 },
    attack: 0.025, decay: 0.21, sustain: 0.68, release: 0.16, level: 0.36, preview: 0.38,
  },
  'hard-lead': {
    defaultPitch: 64,
    tones: [
      { type: 'sawtooth', gain: 0.47, detune: -5, pan: -0.27 },
      { type: 'sawtooth', gain: 0.38, detune: 7, pan: 0.25 },
      { type: 'square', gain: 0.12, transpose: -12 },
    ],
    filter: { start: 5700, end: 2600, time: 0.26, q: 1.6 },
    drive: 1.6, attack: 0.008, decay: 0.16, sustain: 0.71, release: 0.11, level: 0.3, preview: 0.38,
  },
  'ride-bass': {
    defaultPitch: 43,
    tones: [
      { type: 'sawtooth', gain: 0.47 },
      { type: 'square', gain: 0.18, detune: -5 },
      { type: 'sine', gain: 0.44, transpose: -12 },
    ],
    filter: { start: 950, end: 215, time: 0.27, q: 1.8 },
    attack: 0.012, decay: 0.2, sustain: 0.63, release: 0.12, level: 0.41, preview: 0.45,
  },
  '808': {
    defaultPitch: 36,
    tones: [
      { type: 'sine', gain: 0.94, sweep: 10, sweepTime: 0.05 },
      { type: 'triangle', gain: 0.15, transpose: 12, sweep: 10, sweepTime: 0.05 },
    ],
    filter: { start: 920, end: 430, time: 0.11, q: 0.7 },
    drive: 2.7, attack: 0.013, decay: 0.62, sustain: 0.48, release: 0.24, level: 0.55, preview: 0.68,
  },
  clap: {
    defaultPitch: 39,
    percussion: true,
    noise: { type: 'bandpass', frequency: 1540, q: 0.75, gain: 0.86, bursts: [0, 0.012, 0.024, 0.037] },
    attack: 0.002, decay: 0.13, sustain: 0.001, release: 0.04, level: 0.77, preview: 0.21, maximum: 0.31,
  },
  snare: {
    defaultPitch: 38,
    percussion: true,
    tones: [
      { type: 'triangle', gain: 0.45, transpose: 17, sweep: 4, sweepTime: 0.033, decay: 0.09 },
    ],
    noise: { type: 'highpass', frequency: 1290, q: 0.7, gain: 0.7 },
    attack: 0.003, decay: 0.17, sustain: 0.001, release: 0.045, level: 0.7, preview: 0.25, maximum: 0.36,
  },
  kick: {
    defaultPitch: 36,
    percussion: true,
    tones: [
      { type: 'sine', gain: 1, transpose: -4, sweep: 25, sweepTime: 0.062 },
      { type: 'triangle', gain: 0.18, transpose: 8, sweep: 19, sweepTime: 0.034, decay: 0.035 },
    ],
    drive: 1.4, attack: 0.004, decay: 0.21, sustain: 0.001, release: 0.045, level: 0.65, preview: 0.28, maximum: 0.37,
  },
}

const floor = 0.0001
const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value))
const frequency = (pitch) => 440 * 2 ** ((pitch - 69) / 12)
const saturationCurves = new Map()

function saturationCurve(drive) {
  if (!saturationCurves.has(drive)) {
    const ceiling = Math.tanh(drive)
    saturationCurves.set(drive, Float32Array.from({ length: 1024 }, (_, index) =>
      Math.tanh((index / 511.5 - 1) * drive) / ceiling))
  }
  return saturationCurves.get(drive)
}

function createNoise(context) {
  const buffer = context.createBuffer(1, context.sampleRate, context.sampleRate)
  const samples = buffer.getChannelData(0)
  for (let index = 0; index < samples.length; index += 1) samples[index] = Math.random() * 2 - 1
  return buffer
}

function bendSemitones(note, bend) {
  return bend.semitones ?? (bend.pitch - note.pitch)
}

function endingPitch(note) {
  let latestTime = -1
  let endingBend = 0
  for (const bend of note.bends ?? []) {
    const semitones = bendSemitones(note, bend)
    if (bend.time >= 0 && bend.time <= note.duration && bend.time >= latestTime && Number.isFinite(semitones)) {
      latestTime = bend.time
      endingBend = semitones
    }
  }
  return note.pitch + endingBend
}

function bendCurve(note, glideFrom, glideTime, elapsed, length, bendLimit = 48) {
  const bends = new Map([[0, 0]])
  for (const bend of note.bends ?? []) {
    const semitones = bendSemitones(note, bend)
    if (Number.isFinite(bend.time) && bend.time >= 0 && Number.isFinite(semitones)) {
      bends.set(bend.time, semitones)
    }
  }
  const points = [...bends].sort(([first], [second]) => first - second)
  const end = elapsed + length
  const times = new Set([elapsed, end])
  for (const [time] of points) if (time > elapsed && time < end) times.add(time)
  if (glideTime > elapsed && glideTime < end && Number.isFinite(glideFrom)) times.add(glideTime)
  const glideDistance = Number.isFinite(glideFrom) ? glideFrom - note.pitch - bends.get(0) : 0
  let cursor = 0
  return [...times].sort((first, second) => first - second).map((time) => {
    while (cursor + 1 < points.length && points[cursor + 1][0] <= time) cursor += 1
    const [leftTime, leftValue] = points[cursor]
    const [rightTime, rightValue] = points[cursor + 1] ?? points[cursor]
    const progress = rightTime > leftTime ? (time - leftTime) / (rightTime - leftTime) : 0
    const bend = leftValue + (rightValue - leftValue) * progress
    const glide = glideDistance * Math.max(0, 1 - time / glideTime)
    return { time: time - elapsed, cents: clamp(bend + glide, -bendLimit, bendLimit) * 100 }
  })
}

const overlapThreshold = 0.000001
const noteEnd = (note) => note.start + note.duration

function canPlayLegato(notes) {
  if (notes.length < 2) return false
  return notes.slice(1).every((note, index) => {
    const previous = notes[index]
    const earlier = notes[index - 1]
    return note.legato === true
      && note.start - previous.start > overlapThreshold
      && noteEnd(note) - noteEnd(previous) > overlapThreshold
      && (!earlier || noteEnd(earlier) <= note.start + overlapThreshold)
  })
}

function makeLegatoPhrase(notes, glideTime) {
  const first = notes[0]
  const duration = noteEnd(notes.at(-1)) - first.start
  const bends = []
  const velocities = []
  let previousPitch
  for (const [index, note] of notes.entries()) {
    const start = note.start - first.start
    const end = notes[index + 1] ? notes[index + 1].start - first.start : duration
    const length = end - start
    const curve = bendCurve(note, previousPitch, glideTime, 0, length, Infinity)
    for (const point of curve) {
      bends.push({
        time: point.time === length ? end : start + point.time,
        semitones: note.pitch - first.pitch + point.cents / 100,
      })
    }
    previousPitch = note.pitch + curve.at(-1).cents / 100
    velocities.push({ time: start, velocity: note.velocity })
  }
  return { pitch: first.pitch, start: first.start, duration, bends, velocities, sourceId: first.sourceId }
}

function joinLegatoNotes(notes, glideTime) {
  const phrases = []
  let group = []
  let end = -Infinity

  function finishGroup() {
    // An equal onset, a nested note, or three simultaneous notes can be a chord.
    if (canPlayLegato(group)) phrases.push(makeLegatoPhrase(group, glideTime))
    else for (const note of group) phrases.push(note)
  }

  for (const note of notes) {
    if (note.start >= end - overlapThreshold) {
      finishGroup()
      group = []
      end = -Infinity
    }
    group.push(note)
    end = Math.max(end, noteEnd(note))
  }
  finishGroup()
  return phrases
}

function velocityGain(velocity) {
  return clamp((velocity ?? 100) / 127, 0, 1) ** 0.75
}

function applyVelocity(parameter, note, level, when, elapsed, length) {
  if (!note.velocities) {
    parameter.value = level * velocityGain(note.velocity)
    return
  }

  const points = [{ time: 0, gain: velocityGain(note.velocities[0].velocity) }]
  for (let index = 1; index < note.velocities.length; index += 1) {
    const { time, velocity } = note.velocities[index]
    const nextTime = note.velocities[index + 1]?.time ?? note.duration
    const lastGain = points.at(-1).gain
    points.push({ time, gain: lastGain }, { time: time + Math.min(0.035, nextTime - time), gain: velocityGain(velocity) })
  }

  let index = 0
  while (index + 1 < points.length && points[index + 1].time <= elapsed) index += 1
  const before = points[index]
  const after = points[index + 1]
  const startGain = after ? before.gain + (after.gain - before.gain) * (elapsed - before.time) / (after.time - before.time) : before.gain
  parameter.setValueAtTime(level * startGain, when)
  for (const { time, gain } of points.slice(index + 1)) {
    if (time > elapsed + length) break
    parameter.linearRampToValueAtTime(level * gain, when + time - elapsed)
  }
}

function applyDetune(parameter, curve, when, detune = 0) {
  parameter.setValueAtTime(detune + curve[0].cents, when)
  for (const point of curve.slice(1)) {
    parameter.linearRampToValueAtTime(detune + point.cents, when + point.time)
  }
}

function addTone(context, tone, pitch, curve, when, length, elapsed, input) {
  const oscillator = context.createOscillator()
  oscillator.type = tone.type
  const target = frequency(pitch + (tone.transpose ?? 0))
  const sweep = tone.sweep ? tone.sweep * Math.max(0, 1 - elapsed / tone.sweepTime) : 0
  oscillator.frequency.setValueAtTime(sweep > 0 ? target * 2 ** (sweep / 12) : target, when)
  if (sweep > 0) {
    oscillator.frequency.exponentialRampToValueAtTime(target, when + tone.sweepTime - elapsed)
  }
  applyDetune(oscillator.detune, curve, when, tone.detune)

  const gain = context.createGain()
  gain.gain.setValueAtTime(tone.gain, when)
  if (tone.decay) gain.gain.exponentialRampToValueAtTime(floor, when + Math.min(tone.decay, length))
  oscillator.connect(gain)
  if (tone.pan && context.createStereoPanner) {
    const panner = context.createStereoPanner()
    panner.pan.value = tone.pan
    gain.connect(panner).connect(input)
  } else {
    gain.connect(input)
  }
  return oscillator
}

function addNoise(context, buffer, noise, pitch, curve, when, length, input) {
  const source = context.createBufferSource()
  source.buffer = buffer
  source.loop = true
  const filter = context.createBiquadFilter()
  filter.type = noise.type
  filter.frequency.value = clamp(noise.frequency * 2 ** ((pitch - 39) / 12), 160, 8000)
  filter.Q.value = noise.q
  applyDetune(filter.detune, curve, when)
  const gain = context.createGain()
  gain.gain.value = noise.bursts ? floor : noise.gain
  for (const burst of noise.bursts ?? []) {
    if (burst >= length) break
    const tail = burst === noise.bursts.at(-1) ? 0.093 : 0.01
    gain.gain.setValueAtTime(floor, when + burst)
    gain.gain.linearRampToValueAtTime(noise.gain, when + burst + 0.002)
    gain.gain.exponentialRampToValueAtTime(floor, when + burst + tail)
  }
  source.connect(filter).connect(gain).connect(input)
  return source
}

function sampleFallback(pitch) {
  if (!Number.isFinite(pitch) || pitch === 35 || pitch === 36) return 'kick'
  if (pitch === 37 || pitch === 38 || pitch === 40) return 'snare'
  return 'clap'
}

function createSampleVoice(context, master, sample, note, { when, duration, elapsed, volume }) {
  const length = Math.min(duration, sample.duration - elapsed)
  if (length <= 0) return null

  const source = context.createBufferSource()
  const output = context.createGain()
  source.buffer = sample
  output.gain.value = volume * velocityGain(note.velocity)
  source.connect(output).connect(master)

  let stopped = false
  const voice = {
    onEnded: null,
    stop() {
      if (stopped) return
      stopped = true
      const now = context.currentTime
      output.gain.setTargetAtTime(0, now, 0.005)
      source.stop(Math.min(when + length, now + 0.02))
    },
  }
  source.onended = () => {
    stopped = true
    source.disconnect()
    output.disconnect()
    voice.onEnded?.()
  }
  source.start(when, elapsed, length)
  return voice
}

function createVoice(context, master, noiseBuffer, instrument, note, timing) {
  if (timing.sampleBuffer) return createSampleVoice(context, master, timing.sampleBuffer, note, timing)
  const profile = profiles[instrument] ?? profiles['soft-lead']
  const { when, duration, elapsed, glideFrom, glideTime, volume } = timing
  const length = Math.min(duration, (profile.maximum ?? Infinity) - elapsed)
  if (length <= 0) return null
  const pitch = clamp(note.pitch, 0, 127)
  const input = context.createGain()
  const envelope = context.createGain()
  const output = context.createGain()
  let destination = input
  if (profile.filter) {
    const { start, end, time, q } = profile.filter
    const filter = context.createBiquadFilter()
    filter.type = 'lowpass'
    filter.Q.value = q
    filter.frequency.setValueAtTime(start, when)
    filter.frequency.exponentialRampToValueAtTime(end, when + time)
    destination = destination.connect(filter)
  }
  if (profile.drive) {
    const shaper = context.createWaveShaper()
    shaper.curve = saturationCurve(profile.drive)
    shaper.oversample = '2x'
    destination = destination.connect(shaper)
  }
  destination.connect(envelope).connect(output).connect(master)
  applyVelocity(output.gain, note, profile.level * volume, when, elapsed, length)

  const attackAt = when + Math.min(length * 0.45, profile.attack)
  const releaseAt = when + length
  const sustainAt = Math.min(attackAt + profile.decay, releaseAt)
  let end = releaseAt + profile.release
  envelope.gain.setValueAtTime(floor, when)
  envelope.gain.exponentialRampToValueAtTime(1, attackAt)
  envelope.gain.exponentialRampToValueAtTime(profile.sustain, sustainAt)
  envelope.gain.setValueAtTime(profile.sustain, releaseAt)
  envelope.gain.exponentialRampToValueAtTime(floor, end)

  const curve = bendCurve(note, glideFrom, glideTime, elapsed, length, note.velocities ? Infinity : 48)
  const sources = (profile.tones ?? []).map((tone) => addTone(context, tone, pitch, curve, when, length, elapsed, input))
  if (profile.noise) sources.push(addNoise(context, noiseBuffer(), profile.noise, pitch, curve, when, length, input))

  let stopped = false
  let remaining = sources.length
  const voice = {
    onEnded: null,
    retime(updated, { when, duration, elapsed, glideFrom, glideTime, volume }) {
      if (stopped || remaining === 0 || profile.percussion) return
      const length = Math.min(duration, (profile.maximum ?? Infinity) - elapsed)
      if (length <= 0) return
      const updatedCurve = bendCurve(updated, glideFrom, glideTime, elapsed, length, updated.velocities ? Infinity : 48)
      for (const [index, tone] of (profile.tones ?? []).entries()) {
        const parameter = sources[index].detune
        if (parameter.cancelAndHoldAtTime) parameter.cancelAndHoldAtTime(when)
        else parameter.cancelScheduledValues(when)
        applyDetune(parameter, updatedCurve, when, tone.detune)
      }
      if (updated.velocities) {
        if (output.gain.cancelAndHoldAtTime) output.gain.cancelAndHoldAtTime(when)
        else output.gain.cancelScheduledValues(when)
        applyVelocity(output.gain, updated, profile.level * volume, when, elapsed, length)
      }
      voice.finishAt(when + length)
    },
    finishAt(time) {
      if (stopped || remaining === 0 || profile.percussion) return
      const now = context.currentTime
      const release = Math.max(now + 0.001, time)
      if (envelope.gain.cancelAndHoldAtTime) envelope.gain.cancelAndHoldAtTime(now)
      else {
        envelope.gain.cancelScheduledValues(now)
        envelope.gain.setValueAtTime(profile.sustain, now)
      }
      envelope.gain.setTargetAtTime(profile.sustain, now, 0.01)
      envelope.gain.setValueAtTime(profile.sustain, release)
      end = release + profile.release
      envelope.gain.exponentialRampToValueAtTime(floor, end)
      for (const source of sources) source.stop(end)
    },
    stop() {
      if (stopped || remaining === 0) return
      stopped = true
      const now = context.currentTime
      if (note.velocities) {
        if (output.gain.cancelAndHoldAtTime) output.gain.cancelAndHoldAtTime(now)
        else output.gain.cancelScheduledValues(now)
      }
      output.gain.setTargetAtTime(0, now, 0.006)
      for (const source of sources) source.stop(Math.min(end, now + 0.025))
    },
  }
  for (const source of sources) {
    source.onended = () => {
      source.disconnect()
      remaining -= 1
      if (remaining === 0) {
        input.disconnect()
        envelope.disconnect()
        output.disconnect()
        voice.onEnded?.()
      }
    }
    source.start(when)
    source.stop(end)
  }
  return voice
}

function createMaster(context) {
  const master = context.createDynamicsCompressor()
  master.threshold.value = -15
  master.knee.value = 18
  master.ratio.value = 4
  master.attack.value = 0.006
  master.release.value = 0.18
  master.connect(context.destination)
  return master
}

function trackEvents(tracks, { offset = 0, duration } = {}) {
  const timelineEnd = Number.isFinite(duration) ? offset + Math.max(0, duration) : Infinity
  let end = Number.isFinite(timelineEnd) ? timelineEnd : offset
  const events = []
  for (const track of tracks) {
    const volume = clamp(track.volume ?? 0.85, 0, 1)
    if (track.muted || volume === 0) continue
    const oneShot = track.instrument === 'drum-sample'
    const bufferLength = track.sampleBuffer?.duration
    const sampleBuffer = oneShot && Number.isFinite(bufferLength) && bufferLength > 0 ? track.sampleBuffer : undefined
    const instrument = oneShot && !sampleBuffer ? sampleFallback(track.drumPitch) : track.instrument
    const notes = (track.notes ?? []).filter((note) => Number.isFinite(note.start) && note.start >= 0 && (
      oneShot || (Number.isFinite(note.pitch) && Number.isFinite(note.duration) && note.duration > 0)
    ))
    notes.sort((first, second) => first.start - second.start)
    const glideTime = clamp(track.glideTime ?? 0.115, 0.01, 0.6)
    const phrases = track.autoGlide && !oneShot && !track.percussion && !profiles[instrument]?.percussion
      ? joinLegatoNotes(notes, glideTime)
      : notes
    const glide = track.glide && !oneShot
    let previous
    for (const source of phrases) {
      if (source.start >= timelineEnd) break
      const note = oneShot ? {
        pitch: profiles[instrument]?.defaultPitch ?? 36,
        start: source.start,
        duration: sampleBuffer ? bufferLength : profiles[instrument].preview,
        velocity: source.velocity, sourceId: source.sourceId,
      } : source
      const legato = previous && note.start - previous.start > 0.015
        && note.start - noteEnd(previous) < 0.22
      const glideFrom = glide && legato ? endingPitch(previous) : undefined
      previous = note
      const eventEnd = oneShot ? noteEnd(note) : Math.min(timelineEnd, noteEnd(note))
      if (eventEnd <= offset) continue
      events.push({ instrument, note: glide || track.perfectTune || note.velocities ? note : { ...note, bends: [] }, end: eventEnd, sampleBuffer, glideFrom, glideTime, volume })
      end = Math.max(end, eventEnd)
    }
  }
  events.sort((first, second) => first.note.start - second.note.start)
  return { events, timelineEnd, end }
}

export async function renderInstrumentMix(tracks, { duration, recordings = [], sampleRate = 44100 } = {}) {
  const OfflineAudioContext = globalThis.OfflineAudioContext ?? globalThis.webkitOfflineAudioContext
  if (!OfflineAudioContext) throw new Error('L’export audio n’est pas disponible dans ce navigateur.')

  const { events, timelineEnd, end } = trackEvents(tracks, { duration })
  const audioClips = recordings.filter((clip) => clip.buffer?.duration > 0 && Number.isFinite(clip.start) && clip.start >= 0)
    .map((clip) => {
      const rate = Number.isFinite(clip.rate) && clip.rate > 0 ? clip.rate : 1
      const sourceOffset = clamp(clip.sourceOffset ?? 0, 0, clip.buffer.duration)
      const sourceDuration = clamp(clip.sourceDuration ?? clip.buffer.duration, 0, clip.buffer.duration - sourceOffset)
      return { ...clip, rate, sourceOffset, sourceDuration }
    }).filter((clip) => clip.sourceDuration > 0)
  const recordingEnd = audioClips.reduce((latest, clip) => Math.max(latest, clip.start + clip.sourceDuration / clip.rate), 0)
  const length = Math.max(end, Math.min(recordingEnd, timelineEnd))
  const context = new OfflineAudioContext(2, Math.ceil((length + 0.6) * sampleRate), sampleRate)
  const master = createMaster(context)
  let noise

  for (const { instrument, note, end: eventEnd, sampleBuffer, glideFrom, glideTime, volume } of events) {
    createVoice(context, master, () => (noise ??= createNoise(context)), instrument, note, {
      when: note.start, duration: eventEnd - note.start, elapsed: 0, sampleBuffer, glideFrom, glideTime, volume,
    })
  }

  for (const { buffer, start, rate, sourceOffset, sourceDuration, volume = 1 } of audioClips) {
    if (start >= timelineEnd || volume <= 0) continue
    const source = context.createBufferSource()
    const gain = context.createGain()
    source.buffer = buffer
    source.playbackRate.value = rate
    gain.gain.value = clamp(volume, 0, 1)
    source.connect(gain).connect(master)
    source.start(start, sourceOffset, Math.min(sourceDuration, (timelineEnd - start) * rate))
  }

  return context.startRendering()
}

export function createInstrumentEngine() {
  let context
  let master
  let noise
  let playback
  let metronome
  let metronomeState
  let playRequest = 0
  let stopRequest = 0
  let metronomeRequest = 0
  let recordingMode = false
  const activeVoices = new Set()
  const clickVoices = new Set()
  const lastPreview = new Map()

  function applyAudioMode() {
    const session = globalThis.navigator?.audioSession
    if (!session) return
    const type = recordingMode ? 'play-and-record' : 'playback'
    try {
      if (session.type !== type) session.type = type
    } catch {
      // Browsers with limited Audio Session support keep their default route.
    }
  }

  function setRecordingMode(active) {
    recordingMode = Boolean(active)
    applyAudioMode()
  }

  function getContext() {
    if (context) return context
    const AudioContext = globalThis.AudioContext ?? globalThis.webkitAudioContext
    if (!AudioContext) throw new Error('Le moteur audio n’est pas disponible dans ce navigateur.')
    applyAudioMode()
    context = new AudioContext()
    master = createMaster(context)
    return context
  }

  async function resume() {
    applyAudioMode()
    const audio = getContext()
    if (audio.state !== 'running') await audio.resume()
    if (audio.state !== 'running') throw new Error('La sortie audio est suspendue. Touchez Lecture pour la réactiver.')
    return audio
  }

  function schedule(instrument, note, timing, voices = activeVoices) {
    const voice = createVoice(context, master, () => (noise ??= createNoise(context)), instrument, note, timing)
    if (!voice) return
    voice.when = timing.when
    voice.sourceId = note.sourceId
    activeVoices.add(voice)
    voices.add(voice)
    voice.onEnded = () => {
      activeVoices.delete(voice)
      voices.delete(voice)
    }
  }

  function stopPlayback(preserveVoices = false) {
    if (!playback) return new Set()
    clearInterval(playback.timer)
    const voices = playback.voices
    const now = context.currentTime
    for (const voice of voices) {
      if (preserveVoices && voice.when <= now) continue
      voice.stop()
      voices.delete(voice)
    }
    playback = undefined
    return voices
  }

  function stop() {
    playRequest += 1
    stopRequest += 1
    stopPlayback()
    stopMetronome()
    for (const voice of activeVoices) voice.stop()
    lastPreview.clear()
  }

  function scheduleClick(when, accented, beatIndex) {
    // A short filtered noise burst and a low resonant body evoke a rimshot.
    const end = when + 0.065
    const noiseSource = context.createBufferSource()
    const noiseFilter = context.createBiquadFilter()
    const noiseGain = context.createGain()
    const body = context.createOscillator()
    const bodyGain = context.createGain()
    noise ??= createNoise(context)
    noiseSource.buffer = noise
    noiseFilter.type = 'bandpass'
    noiseFilter.frequency.value = 2100
    noiseFilter.Q.value = 0.7
    noiseGain.gain.setValueAtTime(floor, when)
    noiseGain.gain.linearRampToValueAtTime(accented ? 0.7 : 0.5, when + 0.001)
    noiseGain.gain.exponentialRampToValueAtTime(floor, when + 0.048)
    noiseSource.connect(noiseFilter).connect(noiseGain).connect(master)

    body.type = 'sine'
    body.frequency.setValueAtTime(660, when)
    body.frequency.exponentialRampToValueAtTime(410, when + 0.035)
    bodyGain.gain.setValueAtTime(floor, when)
    bodyGain.gain.linearRampToValueAtTime(accented ? 0.3 : 0.21, when + 0.001)
    bodyGain.gain.exponentialRampToValueAtTime(floor, end)
    body.connect(bodyGain).connect(master)

    let remaining = 2
    function stopClick() {
      const now = context.currentTime
      for (const gain of [noiseGain, bodyGain]) {
        gain.gain.cancelScheduledValues(now)
        gain.gain.setTargetAtTime(floor, now, 0.003)
      }
      const stopAt = Math.min(end, now < when ? now : now + 0.01)
      noiseSource.stop(stopAt)
      body.stop(stopAt)
    }
    stopClick.when = when
    stopClick.beatIndex = beatIndex
    clickVoices.add(stopClick)
    for (const source of [noiseSource, body]) {
      source.onended = () => {
        source.disconnect()
        remaining -= 1
        if (!remaining) {
          noiseFilter.disconnect()
          noiseGain.disconnect()
          bodyGain.disconnect()
          clickVoices.delete(stopClick)
        }
      }
      source.start(when)
      source.stop(end)
    }
  }

  function stopMetronome() {
    metronomeRequest += 1
    clearInterval(metronome)
    metronome = undefined
    metronomeState = undefined
    for (const stopClick of clickVoices) stopClick()
    clickVoices.clear()
  }

  async function startMetronome({ bpm, startTime, offset = 0, duration, beatsPerBar = 4, loopLength } = {}) {
    if (!Number.isFinite(bpm) || bpm < 1 || bpm > 400) throw new RangeError('Le tempo du métronome est invalide.')
    stopMetronome()
    const request = metronomeRequest
    const audio = await resume()
    if (request !== metronomeRequest) return

    const step = 60 / bpm
    const start = Number.isFinite(startTime) ? startTime : audio.currentTime + 0.035
    const from = Number.isFinite(offset) ? Math.max(0, offset / step) : 0
    const period = Number.isFinite(loopLength) && loopLength >= 128 / audio.sampleRate ? loopLength / step : 0
    const state = {
      bpm, start, from, period,
      end: Number.isFinite(duration) ? from + Math.max(0, duration) / step : Infinity,
      bar: Number.isFinite(beatsPerBar) ? Math.max(1, Math.round(beatsPerBar)) : 4,
      next: 0,
    }
    state.beatsInLoop = period ? Math.max(1, Math.ceil(period - 1e-8)) : 0
    metronomeState = state

    function scheduleAhead() {
      if (request !== metronomeRequest) return
      const now = audio.currentTime
      const step = 60 / state.bpm
      const end = state.start + (state.end - state.from) * step
      if (now >= end) {
        clearInterval(metronome)
        metronome = undefined
        metronomeState = undefined
        return
      }
      const horizon = Math.min(now + 0.14, end)
      const position = Math.max(state.from, state.from + (now - state.start - 0.012) / step)
      const cycle = state.period ? Math.floor(position / state.period) : 0
      const beat = Math.ceil(position - cycle * state.period - 1e-8)
      state.next = Math.max(state.next, cycle * state.beatsInLoop + beat)
      while (true) {
        const cycleNumber = state.beatsInLoop ? Math.floor(state.next / state.beatsInLoop) : 0
        const beatNumber = state.beatsInLoop ? state.next % state.beatsInLoop : state.next
        const when = state.start + (cycleNumber * state.period + beatNumber - state.from) * step
        if (when >= horizon) break
        scheduleClick(Math.max(now, when), beatNumber % state.bar === 0, state.next)
        state.next += 1
      }
    }

    state.scheduleAhead = scheduleAhead
    metronome = setInterval(scheduleAhead, 25)
    scheduleAhead()
  }

  function setMetronomeTempo(bpm) {
    const state = metronomeState
    if (!state || !Number.isFinite(bpm) || bpm < 1 || bpm > 400) return false
    const now = context.currentTime
    if (now >= state.start) {
      state.from += (now - state.start) * state.bpm / 60
      state.start = now
    }
    state.bpm = bpm
    state.next = 0
    for (const stopClick of clickVoices) {
      if (stopClick.when > now + 0.008) {
        stopClick()
        clickVoices.delete(stopClick)
      } else {
        state.next = Math.max(state.next, stopClick.beatIndex + 1)
      }
    }
    state.scheduleAhead()
    return true
  }

  async function preview(instrument, pitch, { duration, velocity = 100, trackId = instrument, glide = false, glideTime = 0.115, volume = 0.85 } = {}) {
    const request = stopRequest
    const audio = await resume()
    if (request !== stopRequest) return
    const oneShot = instrument === 'drum-sample'
    const preset = oneShot ? sampleFallback(pitch) : instrument
    const profile = profiles[preset] ?? profiles['soft-lead']
    const midiPitch = oneShot ? profile.defaultPitch : pitch ?? profile.defaultPitch
    const when = audio.currentTime + 0.01
    const previous = lastPreview.get(trackId)
    const glideFrom = glide && !oneShot && previous?.instrument === instrument && when - previous.when < 0.55 ? previous.pitch : undefined
    lastPreview.set(trackId, { instrument: preset, pitch: midiPitch, when })
    const midiVelocity = velocity > 0 && velocity <= 1 ? Math.round(velocity * 127) : velocity
    schedule(preset, { pitch: midiPitch, velocity: midiVelocity }, {
      when, duration: Math.max(0.025, duration ?? profile.preview), elapsed: 0,
      glideFrom, glideTime: clamp(glideTime, 0.01, 0.6), volume: clamp(volume, 0, 1),
    })
  }

  async function previewSample(sampleBuffer, { velocity = 100, volume = 1 } = {}) {
    if (!sampleBuffer || !Number.isFinite(sampleBuffer.duration) || sampleBuffer.duration <= 0) return
    const request = stopRequest
    const audio = await resume()
    if (request !== stopRequest) return
    schedule('drum-sample', { velocity }, {
      when: audio.currentTime + 0.01, duration: sampleBuffer.duration, elapsed: 0,
      sampleBuffer, volume: clamp(volume, 0, 1),
    })
  }

  async function play(tracks, { offset = 0, duration, loop = false, onCycle, onEnded, preserveVoices = false } = {}) {
    const request = ++playRequest
    const audio = await resume()
    if (request !== playRequest) return null
    const voices = stopPlayback(preserveVoices)

    const from = Math.max(0, offset)
    const initialPlan = trackEvents(tracks, { offset: from, duration })
    const nominalEnd = Number.isFinite(initialPlan.timelineEnd) ? initialPlan.timelineEnd : initialPlan.end
    const loopLength = loop && nominalEnd > from && nominalEnd >= 128 / audio.sampleRate ? nominalEnd : 0
    const length = (loopLength || initialPlan.end) - from
    const startTime = audio.currentTime + 0.035
    const timing = { startTime, duration: length, offset: from }
    if (loopLength) timing.loopLength = loopLength
    const loopEvents = loopLength && from > 0 ? trackEvents(tracks, { duration: loopLength }).events : initialPlan.events
    const session = { voices, timer: null }
    playback = session
    let cycle = { ...timing, number: 0, events: initialPlan.events, index: 0, announced: false }

    function makeCycle(number) {
      return {
        number, startTime: startTime + length + (number - 1) * loopLength, offset: 0, duration: loopLength,
        events: loopEvents, index: 0, announced: false,
      }
    }

    function scheduleAhead() {
      if (playback !== session) return
      const now = audio.currentTime
      const firstEnd = startTime + length
      if (!loopLength && now >= firstEnd) {
        clearInterval(session.timer)
        playback = undefined
        onEnded?.()
        return
      }
      if (loopLength && now >= firstEnd) {
        const current = 1 + Math.floor((now - firstEnd) / loopLength)
        if (cycle.number < current) cycle = makeCycle(current)
      }

      const horizon = now + (loopLength ? clamp(loopLength * 4, 0.06, 0.16) : 0.16)
      while (cycle.startTime < horizon) {
        const { offset, startTime, duration, events } = cycle
        if (!cycle.announced) {
          cycle.announced = true
          onCycle?.({ startTime, offset, duration: loopLength ? duration : nominalEnd - offset })
          if (playback !== session) return
        }
        const position = offset + now - startTime
        const limit = offset + Math.min(horizon - startTime, duration)
        while (cycle.index < events.length && events[cycle.index].note.start < limit) {
          const { instrument, note, end: eventEnd, sampleBuffer, glideFrom, glideTime, volume } = events[cycle.index]
          cycle.index += 1
          const start = Math.max(note.start, offset, position)
          const playDuration = eventEnd - start
          if (playDuration <= 0) continue
          if (preserveVoices && cycle.number === 0 && note.sourceId && note.start < offset) {
            const sounding = [...session.voices].find((voice) =>
              voice.sourceId === note.sourceId && voice.when <= now)
            if (sounding) {
              sounding.retime?.(note, {
                when: startTime + start - offset, duration: playDuration,
                elapsed: start - note.start, glideFrom, glideTime, volume,
              })
              continue
            }
          }
          schedule(instrument, note, {
            when: startTime + start - offset, duration: playDuration,
            elapsed: start - note.start, sampleBuffer, glideFrom, glideTime, volume,
          }, session.voices)
        }
        if (!loopLength || startTime + duration >= horizon) break
        cycle = makeCycle(cycle.number + 1)
      }
    }

    session.timer = setInterval(scheduleAhead, 30)
    scheduleAhead()
    return request === playRequest ? timing : null
  }

  return { getContext, resume, setRecordingMode, preview, previewSample, startMetronome, stopMetronome, setMetronomeTempo, play, stop }
}
