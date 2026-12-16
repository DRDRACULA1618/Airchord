const paths = {
  activity: '<path d="M3 12h4l3-7 4 14 3-7h4"/>',
  'audio-lines': '<path d="M3 10v4m4-8v12m5-15v18m5-15v12m4-8v4"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  'circle-dot': '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2"/>',
  download: '<path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4"/>',
  drum: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v11c0 4 16 4 16 0V6m-11 4 3 8 3-8"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  hand: '<path d="M9 12V5a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-5a1.5 1.5 0 0 1 3 0v7-2a1.5 1.5 0 0 1 3 0v4a7 7 0 0 1-13 4l-4-6a1.5 1.5 0 0 1 2-2z"/>',
  'hard-drive': '<rect x="3" y="8" width="18" height="10" rx="2"/><path d="M3 10 5 5h14l2 5M7 14h.01m4 0h.01"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
  metronome: '<path d="m9 3-5 17a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1L15 3zM8 17h8m-4 0 4-10"/><circle cx="16" cy="7" r="1"/>',
  repeat: '<path d="m17 2 4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-1v2a3 3 0 0 1-3 3H3"/>',
  mic: '<rect x="9" y="2.5" width="6" height="12" rx="3"/><path d="M5.5 10.5v1a6.5 6.5 0 0 0 13 0v-1M12 18v3m-3 0h6"/>',
  mute: '<path d="M11 5 6 9H3v6h3l5 4zm6 4 5 6m0-6-5 6"/>',
  pause: '<path fill="currentColor" stroke="none" d="M7 5h4v14H7zm6 0h4v14h-4z"/>',
  piano: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v10m6-10v10M7 20v-5h4v5m2 0v-5h4v5"/>',
  play: '<path fill="currentColor" stroke="none" d="M8 5.5a.7.7 0 0 1 1.1-.6l10 6.5a.7.7 0 0 1 0 1.2l-10 6.5a.7.7 0 0 1-1.1-.6z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  square: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/>',
  undo: '<path d="M9 7 4 12l5 5M4 12h10a6 6 0 0 1 6 6"/>',
  redo: '<path d="m15 7 5 5-5 5m5-5H10a6 6 0 0 0-6 6"/>',
  upload: '<path d="M12 16V4m-4 4 4-4 4 4M4 16v4h16v-4"/>',
  volume: '<path d="M11 5 6 9H3v6h3l5 4zm4 4a4.2 4.2 0 0 1 0 6m2-8a7 7 0 0 1 0 10"/>',
  waveform: '<path d="M2 12h3l3-6 3 13 3-15 3 12 2-4h3"/>',
  waves: '<path d="M2 7c3 0 3-2 5-2s3 2 5 2 3-2 5-2 3 2 5 2M2 12c3 0 3-2 5-2s3 2 5 2 3-2 5-2 3 2 5 2M2 17c3 0 3-2 5-2s3 2 5 2 3-2 5-2 3 2 5 2"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  zap: '<path d="m14 2-9 12h6l-1 8 9-12h-6z"/>',
};

export function icon(name) {
  return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || ''}</svg>`;
}
