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
    noise: { type: 'bandpass', frequency: 1540, q: 0.75, gain: 0.86, bursts: [0, 0.012, 0.024, 0.037] },
    attack: 0.002, decay: 0.13, sustain: 0.001, release: 0.04, level: 0.77, preview: 0.21, maximum: 0.31,
  },
  snare: {
    defaultPitch: 38,
    tones: [
      { type: 'triangle', gain: 0.45, transpose: 17, sweep: 4, sweepTime: 0.033, decay: 0.09 },
    ],
    noise: { type: 'highpass', frequency: 1290, q: 0.7, gain: 0.7 },
    attack: 0.003, decay: 0.17, sustain: 0.001, release: 0.045, level: 0.7, preview: 0.25, maximum: 0.36,
  },
  kick: {
    defaultPitch: 36,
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

function bendCurve(note, glideFrom, glideTime, elapsed, length) {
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
    return { time: time - elapsed, cents: clamp(bend + glide, -48, 48) * 100 }
  })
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

function createVoice(context, master, noiseBuffer, instrument, note, timing) {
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
  const velocity = clamp((note.velocity ?? 100) / 127, 0, 1)
  output.gain.value = profile.level * volume * velocity ** 0.75

  const attackAt = when + Math.min(length * 0.45, profile.attack)
  const releaseAt = when + length
  const sustainAt = Math.min(attackAt + profile.decay, releaseAt)
  const end = releaseAt + profile.release
  envelope.gain.setValueAtTime(floor, when)
  envelope.gain.exponentialRampToValueAtTime(1, attackAt)
  envelope.gain.exponentialRampToValueAtTime(profile.sustain, sustainAt)
  envelope.gain.setValueAtTime(profile.sustain, releaseAt)
  envelope.gain.exponentialRampToValueAtTime(floor, end)

  const curve = bendCurve(note, glideFrom, glideTime, elapsed, length)
  const sources = (profile.tones ?? []).map((tone) => addTone(context, tone, pitch, curve, when, length, elapsed, input))
  if (profile.noise) sources.push(addNoise(context, noiseBuffer(), profile.noise, pitch, curve, when, length, input))

  let stopped = false
  let remaining = sources.length
  const voice = {
    onEnded: null,
    stop() {
      if (stopped || remaining === 0) return
      stopped = true
      const now = context.currentTime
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

export function createInstrumentEngine() {
  let context
  let master
  let noise
  let playback
  let playRequest = 0
  let stopRequest = 0
  const activeVoices = new Set()
  const lastPreview = new Map()

  function getContext() {
    if (context) return context
    const AudioContext = globalThis.AudioContext ?? globalThis.webkitAudioContext
    if (!AudioContext) throw new Error('Le moteur audio n’est pas disponible dans ce navigateur.')
    context = new AudioContext()
    master = context.createDynamicsCompressor()
    master.threshold.value = -15
    master.knee.value = 18
    master.ratio.value = 4
    master.attack.value = 0.006
    master.release.value = 0.18
    master.connect(context.destination)
    return context
  }

  async function resume() {
    const audio = getContext()
    if (audio.state !== 'running') await audio.resume()
    return audio
  }

  function schedule(instrument, note, timing, voices = activeVoices) {
    const voice = createVoice(context, master, () => (noise ??= createNoise(context)), instrument, note, timing)
    if (!voice) return
    activeVoices.add(voice)
    voices.add(voice)
    voice.onEnded = () => {
      activeVoices.delete(voice)
      voices.delete(voice)
    }
  }

  function stopPlayback() {
    if (!playback) return
    clearInterval(playback.timer)
    for (const voice of playback.voices) voice.stop()
    playback = undefined
  }

  function stop() {
    playRequest += 1
    stopRequest += 1
    stopPlayback()
    for (const voice of activeVoices) voice.stop()
    lastPreview.clear()
  }

  async function preview(instrument, pitch, { duration, velocity = 100, trackId = instrument, glide = false, glideTime = 0.115, volume = 0.85 } = {}) {
    const request = stopRequest
    const audio = await resume()
    if (request !== stopRequest) return
    const profile = profiles[instrument] ?? profiles['soft-lead']
    const midiPitch = pitch ?? profile.defaultPitch
    const when = audio.currentTime + 0.01
    const previous = lastPreview.get(trackId)
    const glideFrom = glide && previous?.instrument === instrument && when - previous.when < 0.55 ? previous.pitch : undefined
    lastPreview.set(trackId, { instrument, pitch: midiPitch, when })
    const midiVelocity = velocity > 0 && velocity <= 1 ? Math.round(velocity * 127) : velocity
    schedule(instrument, { pitch: midiPitch, velocity: midiVelocity }, {
      when, duration: Math.max(0.025, duration ?? profile.preview), elapsed: 0,
      glideFrom, glideTime: clamp(glideTime, 0.01, 0.6), volume: clamp(volume, 0, 1),
    })
  }

  async function play(tracks, { offset = 0, duration, onEnded } = {}) {
    const request = ++playRequest
    stopPlayback()
    const audio = await resume()
    if (request !== playRequest) return null

    const from = Math.max(0, offset)
    const events = []
    for (const track of tracks) {
      const volume = clamp(track.volume ?? 0.85, 0, 1)
      if (track.muted || volume === 0) continue
      const notes = (track.notes ?? []).filter((note) => Number.isFinite(note.pitch) && Number.isFinite(note.start)
        && note.start >= 0 && Number.isFinite(note.duration) && note.duration > 0)
      notes.sort((first, second) => first.start - second.start)
      let previous
      for (const note of notes) {
        const noteEnd = note.start + note.duration
        const legato = previous && note.start - previous.start > 0.015
          && note.start - (previous.start + previous.duration) < 0.22
        const glideFrom = track.glide && legato ? endingPitch(previous) : undefined
        const glideTime = clamp(track.glideTime ?? 0.115, 0.01, 0.6)
        previous = note
        if (noteEnd > from) {
          events.push({ instrument: track.instrument, note: track.glide ? note : { ...note, bends: [] }, glideFrom, glideTime, volume })
        }
      }
    }
    events.sort((first, second) => first.note.start - second.note.start)
    const inferredEnd = events.reduce((latest, { note }) => Math.max(latest, note.start + note.duration), from)
    const length = Math.max(0, duration ?? inferredEnd - from)
    const end = from + length
    const startTime = audio.currentTime + 0.035
    const session = { voices: new Set(), timer: null }
    playback = session
    let index = 0

    function scheduleAhead() {
      const position = from + audio.currentTime - startTime
      if (position >= end) {
        clearInterval(session.timer)
        playback = undefined
        onEnded?.()
        return
      }
      const horizon = Math.min(position + 0.16, end)
      while (index < events.length && events[index].note.start < horizon) {
        const { instrument, note, glideFrom, glideTime, volume } = events[index]
        index += 1
        const start = Math.max(note.start, from, position)
        const playDuration = Math.min(note.start + note.duration, end) - start
        if (playDuration <= 0) continue
        schedule(instrument, note, {
          when: startTime + start - from, duration: playDuration,
          elapsed: start - note.start, glideFrom, glideTime, volume,
        }, session.voices)
      }
    }

    session.timer = setInterval(scheduleAhead, 30)
    scheduleAhead()
    return { startTime, duration: length, offset: from }
  }

  return { getContext, resume, preview, play, stop }
}
