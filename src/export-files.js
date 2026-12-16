const encoder = new TextEncoder();
const invalidFilenameCharacters = /[<>:"/\\|?*\p{Cc}\p{Cf}]/gu;
const windowsDeviceName = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i;
const emptyBytes = new Uint8Array(0);

function filenamePart(value, fallback, maxBytes) {
  let name = String(value ?? '').normalize('NFC')
    .replace(invalidFilenameCharacters, ' ')
    .replace(/\s+/gu, ' ')
    .replace(/^[. ]+|[. ]+$/gu, '');
  if (!name) name = fallback;
  if (windowsDeviceName.test(name)) name = `_${name}`;
  const { read } = encoder.encodeInto(name, new Uint8Array(maxBytes));
  return name.slice(0, read).replace(/[. ]+$/gu, '');
}

export function exportStem(project, track) {
  const bpm = Number(project?.bpm);
  const parts = [filenamePart(project?.name, 'Airchord', 96)];
  if (Number.isFinite(bpm) && bpm > 0) parts.push(`${Math.round(bpm * 100) / 100} BPM`);
  if (track) {
    const instrument = filenamePart(track.instrument, 'Piste', 96);
    parts.push(filenamePart(track.name, instrument, 96));
  }
  return parts.join(' - ');
}

function fillPcm(target, source, offset, length) {
  for (let index = 0; index < length; index += 1) {
    const sample = Math.max(-1, Math.min(1, source[offset + index]));
    target[index] = sample * (sample < 0 ? 32768 : 32767);
  }
  return length === target.length ? target : target.subarray(0, length);
}

export async function encodeMp3(audioBuffer, { onProgress } = {}) {
  if (!audioBuffer?.length || !audioBuffer.numberOfChannels) {
    throw new Error('Aucun audio à exporter.');
  }
  const { Mp3Encoder } = await import('@breezystack/lamejs');
  const mp3 = new Mp3Encoder(2, audioBuffer.sampleRate, 192);
  const left = audioBuffer.getChannelData(0);
  const right = audioBuffer.numberOfChannels === 1 ? left : audioBuffer.getChannelData(1);
  const blockSize = 1152;
  const leftPcm = new Int16Array(blockSize);
  const rightPcm = new Int16Array(blockSize);
  const chunks = [];
  let lastYield = performance.now();

  onProgress?.(0);
  for (let offset = 0; offset < audioBuffer.length; offset += blockSize) {
    const length = Math.min(blockSize, audioBuffer.length - offset);
    const leftBlock = fillPcm(leftPcm, left, offset, length);
    const rightBlock = right === left ? leftBlock : fillPcm(rightPcm, right, offset, length);
    const bytes = mp3.encodeBuffer(leftBlock, rightBlock);
    if (bytes.length) chunks.push(bytes);

    if (offset + length < audioBuffer.length && performance.now() - lastYield >= 12) {
      onProgress?.((offset + length) / audioBuffer.length);
      await new Promise(resolve => setTimeout(resolve, 0));
      lastYield = performance.now();
    }
  }

  const tail = mp3.flush();
  if (tail.length) chunks.push(tail);
  onProgress?.(1);
  return new Blob(chunks, { type: 'audio/mpeg' });
}

function archivePath(value) {
  const name = typeof value === 'string' ? value.normalize('NFC') : '';
  const parts = name.split('/');
  if (parts.some(part => !part || part !== filenamePart(part, '', 255))) {
    throw new Error('Un nom de fichier dans l’archive est invalide.');
  }
  return name;
}

export async function makeZip(files) {
  if (!Array.isArray(files) || !files.length) throw new Error('Aucun fichier à ajouter à l’archive.');

  const seen = new Set();
  const entries = files.map(file => {
    const name = archivePath(file?.name);
    const key = name.toLowerCase();
    const blob = file.blob ?? file;
    if (seen.has(key)) throw new Error('Deux fichiers ont le même nom dans l’archive.');
    if (typeof blob.stream !== 'function') throw new Error('Un fichier de l’archive est illisible.');
    seen.add(key);
    return { name, blob };
  });

  const { Zip, ZipPassThrough } = await import('fflate');
  const chunks = [];
  let zipError;
  const archive = new Zip((error, chunk) => {
    if (error) zipError = error;
    else chunks.push(chunk);
  });

  for (const { name, blob } of entries) {
    const entry = new ZipPassThrough(name);
    archive.add(entry);
    const reader = blob.stream().getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        entry.push(value ?? emptyBytes, done);
        if (zipError) throw zipError;
        if (done) break;
      }
    } finally {
      reader.releaseLock();
    }
  }

  archive.end();
  if (zipError) throw zipError;
  return new Blob(chunks, { type: 'application/zip' });
}

export async function shareZip(file) {
  const system = globalThis.navigator;
  if (typeof system?.share !== 'function' || typeof system.canShare !== 'function') return false;
  const files = [file];
  if (!system.canShare({ files })) return false;
  await system.share({ files, title: file.name });
  return true;
}
