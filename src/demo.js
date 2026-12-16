export const trackMeta = {
  voice: { name: 'Voix', color: '#e985a0', tint: '#fce1e9', ink: '#842c4a', icon: 'waveform' },
  'soft-lead': { name: 'Soft Lead', color: '#f38567', tint: '#ffdfd3', ink: '#8f3c27', icon: 'activity' },
  pad: { name: 'Pad', color: '#9e9bec', tint: '#e8e5ff', ink: '#4d448d', icon: 'layers' },
  'hard-lead': { name: 'Hard Lead', color: '#b38bda', tint: '#f0e3fd', ink: '#6a418c', icon: 'zap' },
  'ride-bass': { name: 'Ride Bass', color: '#76ba9a', tint: '#d8f1e3', ink: '#2e694e', icon: 'audio-lines' },
  '808': { name: '808 Mexico Joe', color: '#e5ac57', tint: '#ffedca', ink: '#795419', icon: 'waves' },
  clap: { name: 'Clap Trap', color: '#df8fa6', tint: '#f9e1e8', ink: '#7d3e54', icon: 'hand', drum: true },
  snare: { name: 'Snare Trap', color: '#86a7e0', tint: '#e0ebff', ink: '#3b568b', icon: 'circle-dot', drum: true },
  kick: { name: 'Kick', color: '#6ebabb', tint: '#d9f1ed', ink: '#246669', icon: 'drum', drum: true },
  'drum-sample': { name: 'Percussion importée', color: '#d9b656', tint: '#fbefc7', ink: '#70550d', icon: 'audio-lines', drum: true, drumPitch: 39 },
}

export const MIN_DRUM_PITCH = 35
export const MAX_DRUM_PITCH = 81

export function isDrumPitch(pitch) {
  return Number.isInteger(pitch) && pitch >= MIN_DRUM_PITCH && pitch <= MAX_DRUM_PITCH
}

let nextId = 0

function newId() {
  return globalThis.crypto?.randomUUID?.() ?? `airchord-${Date.now()}-${nextId++}`
}

export function makeTrack(instrument) {
  const { name, drumPitch } = trackMeta[instrument]
  return {
    id: newId(), instrument, name, clips: [],
    muted: false, solo: false, glide: false, autoGlide: false, glideTime: 0.12, transpose: 0, volume: 1,
    ...(drumPitch === undefined ? {} : { drumPitch }),
  }
}

export function makeProject(name = 'Nouvelle idée') {
  return { id: newId(), name, bpm: 96, transpose: 0, tracks: [] }
}

function notes(events) {
  return events.map(([pitch, start, duration, velocity = 85]) => ({
    pitch, start, duration, velocity, bends: [],
  }))
}

function clip(name, start, length, events) {
  return { id: newId(), start, length, name, notes: notes(events) }
}

function chords(events) {
  return events.flatMap(([pitches, start, duration]) =>
    pitches.map((pitch) => [pitch, start, duration, 62]))
}

function hits(pitch, timeAndVelocity) {
  return timeAndVelocity.map(([start, velocity]) => [pitch, start, 0.16, velocity])
}

export function makeDemoProject() {
  const project = makeProject('Première idée')
  const softLead = makeTrack('soft-lead')
  const pad = makeTrack('pad')
  const hardLead = makeTrack('hard-lead')
  const rideBass = makeTrack('ride-bass')
  const subBass = makeTrack('808')
  const clap = makeTrack('clap')
  const snare = makeTrack('snare')
  const kick = makeTrack('kick')

  softLead.clips = [
    clip('Mélodie', 0, 8, [
      [71, 0.5, 0.7, 91], [74, 1.5, 0.44, 86], [78, 2, 1.4, 94],
      [76, 3.5, 0.3, 76], [74, 4, 0.9, 91], [71, 5, 0.66, 80],
      [69, 6, 1.22, 78], [71, 7.5, 0.38, 74],
    ]),
    clip('Variation', 8, 8, [
      [69, 0, 0.75, 87], [74, 1, 0.42, 83], [78, 1.5, 1.32, 93],
      [81, 3, 0.42, 91], [78, 3.5, 0.36, 82], [76, 4, 0.9, 87],
      [73, 5.5, 0.44, 80], [71, 6, 1.6, 89],
    ]),
    clip('Outro', 20, 8, [
      [74, 0.5, 0.72, 76], [78, 1.5, 1.28, 86], [76, 3, 0.43, 78],
      [74, 3.5, 0.36, 72], [73, 4, 0.64, 79], [69, 5, 0.73, 72],
      [71, 6.5, 1.5, 77],
    ]),
  ]

  pad.volume = 0.72
  pad.clips = [
    clip('Accords', 0, 16, chords([
      [[47, 54, 57, 62], 0, 3.85], [[43, 50, 54, 59], 4, 3.85],
      [[50, 57, 61, 66], 8, 3.85], [[45, 52, 57, 59], 12, 3.85],
    ])),
    clip('Accords · reprise', 16, 12, chords([
      [[47, 54, 57, 62], 0, 3.85], [[43, 50, 54, 59], 4, 3.85],
      [[45, 52, 57, 59], 8, 1.85], [[47, 54, 57, 62], 10, 2],
    ])),
  ]

  rideBass.volume = 0.84
  rideBass.clips = [
    clip('Basse', 4, 4, [[43, 0, 1.2], [43, 1.75, 0.65], [47, 2.75, 0.45], [45, 3.5, 0.4]]),
    clip('Basse · reprise', 16, 4, [[47, 0, 1.3], [47, 1.75, 0.7], [54, 2.75, 0.45], [45, 3.5, 0.4]]),
  ]

  subBass.volume = 0.8
  subBass.clips = [
    clip('Sub', 8, 8, [[38, 0, 1.4], [38, 2, 0.72], [45, 3, 0.66], [33, 4, 1.1], [33, 5.5, 0.66], [45, 6.5, 0.5], [35, 7.25, 0.68]]),
    clip('Sub · fin', 20, 8, [[31, 0, 1.3], [31, 2, 0.8], [38, 3, 0.66], [33, 4, 1.3], [35, 6, 1.7]]),
  ]

  clap.volume = 0.72
  clap.clips = [
    clip('Claps', 4, 8, hits(39, [[1, 94], [3, 88], [5, 95], [7, 89]])),
    clip('Claps · reprise', 16, 12, hits(39, [[1, 94], [3, 88], [5, 93], [7, 87], [9, 91], [11, 82]])),
  ]

  snare.volume = 0.65
  snare.clips = [
    clip('Relance', 12, 4, hits(38, [[1, 84], [2.75, 59], [3, 93], [3.5, 72], [3.75, 67]])),
  ]

  kick.volume = 0.87
  kick.clips = [
    clip('Kick', 8, 8, hits(36, [[0, 108], [1.5, 86], [2.5, 96], [4, 105], [5.5, 89], [6.75, 98], [7.5, 84]])),
    clip('Kick · reprise', 16, 12, hits(36, [[0, 108], [2.5, 89], [4, 104], [5.5, 87], [6.5, 94], [8, 104], [9.5, 88], [10.75, 96]])),
  ]

  project.tracks = [softLead, pad, hardLead, rideBass, subBass, clap, snare, kick]
  return project
}
