import { decodeAudio } from './capture.js';

const maxSounds = 64;
const maxSampleBytes = 16 * 1024 * 1024;
const maxKitBytes = 64 * 1024 * 1024;
const maxArchiveBytes = 32 * 1024 * 1024;
const maxArchiveEntries = 2048;
const maxSampleSeconds = 30;

const audioExtensions = new Map(Object.entries({
  aac: 'audio/aac', aif: 'audio/aiff', aifc: 'audio/aiff', aiff: 'audio/aiff',
  caf: 'audio/x-caf', flac: 'audio/flac', m4a: 'audio/mp4', mp3: 'audio/mpeg',
  mp4: 'audio/mp4', oga: 'audio/ogg', ogg: 'audio/ogg', opus: 'audio/ogg',
  wav: 'audio/wav', wave: 'audio/wav', webm: 'audio/webm',
}));

const audioAliases = new Map(Object.entries({
  'audio/vnd.wave': 'audio/wav', 'audio/wave': 'audio/wav', 'audio/x-wav': 'audio/wav',
  'audio/mp3': 'audio/mpeg', 'audio/x-mpeg': 'audio/mpeg', 'audio/x-m4a': 'audio/mp4',
  'audio/m4a': 'audio/mp4', 'audio/x-aiff': 'audio/aiff', 'audio/x-flac': 'audio/flac',
  'audio/x-aac': 'audio/aac',
}));

const percussionPitches = [
  [/\b(?:ride bell|cymbal bell|cloche ride)\b/, 53],
  [/\b(?:pedal (?:hi ?hat|hat|hh)|foot (?:hi ?hat|hat)|charley pedale|phh)\b/, 44],
  [/\b(?:(?:open|ouvert) (?:hi ?hat|hat|hh|charley)|(?:hi ?hat|hat|hh|charley) (?:open|ouvert)|openhat|openhihat|ohat|ohh?|hho)\b/, 46],
  [/\b(?:hi ?hats?|hats?|charley|chh?|hhc?|closedhat|closedhihat)\b/, 42],
  [/\b(?:hand ?clap|claps?|claquement|snap)\b/, 39],
  [/\b(?:rim(?:shot|click)?|side ?stick|cross ?stick)\b/, 37],
  [/\b(?:electric snare|snare electrique)\b/, 40],
  [/\b(?:snare(?:drum)?|caisse claire|sd)\b/, 38],
  [/\b(?:acoustic bass drum|grosse caisse acoustique)\b/, 35],
  [/\b(?:kick(?:drum)?|bass ?drum|grosse caisse|bd)\b/, 36],
  [/\b(?:floor tom|tom floor|tom basse)\b/, 41],
  [/\b(?:high tom|tom high|tom aigu)\b/, 50],
  [/\b(?:mid tom|tom mid|tom medium)\b/, 47],
  [/\b(?:toms?)\b/, 45],
  [/\b(?:china|chinese)\b/, 52],
  [/\bsplash\b/, 55],
  [/\bride\b/, 51],
  [/\b(?:crash|cymbal|cymbale)\b/, 49],
  [/\b(?:tambourin(?:e)?|tamb)\b/, 54],
  [/\b(?:cow ?bell|cloche)\b/, 56],
  [/\b(?:shaker|maracas?)\b/, 70],
  [/\bclaves?\b/, 75],
  [/\b(?:bongos?)\b/, 60],
  [/\b(?:congas?)\b/, 63],
  [/\b(?:timbales?)\b/, 65],
  [/\btriangle\b/, 81],
];

const basename = (name) => name.split(/[/\\]/u).at(-1) || '';
const extension = (name) => basename(name).match(/\.([a-z0-9]+)$/iu)?.[1].toLowerCase();
const sourceStem = (name) => basename(name).replace(/\.[a-z0-9]+$/iu, '');

function soundName(name) {
  const stem = sourceStem(name).normalize('NFC')
    .replace(/[<>:"|?*_.\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/gu, ' ').trim();
  return Array.from(stem).slice(0, 80).join('').trim() || 'Percussion';
}

function drumPitch(name) {
  const words = sourceStem(name).normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([a-z])(\d)/gi, '$1 $2').replace(/(\d)([a-z])/gi, '$1 $2')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ');
  const explicit = Number(words.match(/\b(?:midi|gm)\s+(\d{2})\b/)?.[1]);
  if (explicit >= 35 && explicit <= 81) return explicit;
  return percussionPitches.find(([pattern]) => pattern.test(words))?.[1] ?? 36;
}

function audioType(name, blob) {
  const type = blob?.type?.split(';', 1)[0].trim().toLowerCase();
  const declared = /^audio\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(type) ? type : undefined;
  return audioAliases.get(declared) ?? audioExtensions.get(extension(name)) ?? declared;
}

async function canonicalAudio(name, blob) {
  let type = audioType(name, blob);
  if (!type) return null;

  const header = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  const container = String.fromCharCode(...header.subarray(0, 4));
  const form = String.fromCharCode(...header.subarray(8, 12));
  if (['RIFF', 'RIFX', 'RF64', 'BW64'].includes(container) && form === 'WAVE') type = 'audio/wav';
  else if (container === 'FORM' && ['AIFF', 'AIFC'].includes(form)) type = 'audio/aiff';
  else if (container === 'OggS') type = 'audio/ogg';
  else if (container === 'fLaC') type = 'audio/flac';

  return blob.type === type ? blob : blob.slice(0, blob.size, type);
}

function checkArchiveDirectory(bytes) {
  const view = new DataView(bytes);
  const first = Math.max(0, view.byteLength - 65_557);
  for (let offset = view.byteLength - 22; offset >= first; offset -= 1) {
    if (view.getUint32(offset, true) !== 0x06054b50) continue;
    const commentLength = view.getUint16(offset + 20, true);
    if (offset + 22 + commentLength !== view.byteLength) continue;
    const count = view.getUint16(offset + 10, true);
    if (count > maxArchiveEntries) throw new Error('L’archive contient trop de fichiers.');
    if ((offset >= 20 && view.getUint32(offset - 20, true) === 0x07064b50) ||
      view.getUint16(offset + 4, true) || view.getUint16(offset + 6, true) ||
      view.getUint16(offset + 8, true) !== count) break;
    const directoryStart = view.getUint32(offset + 16, true);
    const directorySize = view.getUint32(offset + 12, true);
    if (directoryStart + directorySize > offset) break;
    return offset + 22;
  }
  throw new Error('L’archive ZIP est illisible.');
}

function archiveEntryName(path) {
  const parts = path.split('/');
  if (path.includes('\\') || parts.some((part) => !part || part.startsWith('.') || part === '__MACOSX')) return '';
  return parts.at(-1);
}

async function readArchive(file, soundSlots, byteSlots, rejected) {
  if (file.size > maxArchiveBytes) throw new Error('L’archive dépasse 32 Mio.');
  const bytes = await file.arrayBuffer();
  const archiveLength = checkArchiveDirectory(bytes);
  const { unzipSync } = await import('fflate');
  let count = 0;
  let total = 0;
  let omitted = 0;
  const seen = new Set();
  const extracted = unzipSync(new Uint8Array(bytes, 0, archiveLength), {
    filter({ name, compression, originalSize, size }) {
      const fileName = archiveEntryName(name);
      if (!fileName || !audioType(fileName)) return false;
      const sizeInBytes = compression === 0 ? size : originalSize;
      if (![0, 8].includes(compression) || !Number.isSafeInteger(sizeInBytes) ||
        sizeInBytes <= 0 || sizeInBytes > maxSampleBytes || seen.has(name) ||
        count >= soundSlots || total + sizeInBytes > byteSlots) {
        omitted += 1;
        return false;
      }
      seen.add(name);
      count += 1;
      total += sizeInBytes;
      return true;
    },
  });
  if (omitted) rejected.push(`${file.name} — ${omitted} échantillon${omitted > 1 ? 's ignorés' : ' ignoré'}.`);
  return Object.entries(extracted).map(([name, content]) => ({
    name: archiveEntryName(name),
    blob: new Blob([content], { type: audioType(name) }),
  }));
}

export async function readDrumKit(files, { decode = decodeAudio } = {}) {
  const sounds = [];
  const rejected = [];
  let totalBytes = 0;
  let inspected = 0;

  for (const file of files ?? []) {
    if (sounds.length >= maxSounds || inspected >= maxSounds) {
      rejected.push(`L’import est limité à ${maxSounds} fichiers et échantillons.`);
      break;
    }
    inspected += 1;
    const source = basename(file.name || '') || 'Fichier audio';
    let entries;
    try {
      const archive = extension(source) === 'zip' || /^(?:application\/zip|application\/x-zip-compressed)$/i.test(file.type);
      entries = archive
        ? await readArchive(file, maxSounds - sounds.length, maxKitBytes - totalBytes, rejected)
        : [{ name: source, blob: file }];
      if (!entries.length) throw new Error('Aucun échantillon audio compatible.');
    } catch (error) {
      rejected.push(`${source} — ${error.message || 'Fichier illisible.'}`);
      continue;
    }

    for (const { name, blob } of entries) {
      try {
        if (!blob.size) throw new Error('Fichier vide.');
        if (blob.size > maxSampleBytes) throw new Error('L’échantillon dépasse 16 Mio.');
        if (totalBytes + blob.size > maxKitBytes) throw new Error('L’import dépasse 64 Mio d’audio.');
        const audio = await canonicalAudio(name, blob);
        if (!audio) throw new Error('Format audio non reconnu.');
        let buffer;
        try {
          buffer = await decode(audio);
        } catch {
          throw new Error('Ce navigateur ne peut pas décoder ce fichier audio.');
        }
        if (!Number.isFinite(buffer?.duration) || buffer.duration <= 0) throw new Error('Le fichier ne contient pas d’audio.');
        if (buffer.duration > maxSampleSeconds) throw new Error(`L’échantillon dépasse ${maxSampleSeconds} secondes.`);
        sounds.push({ name: soundName(name), blob: audio, drumPitch: drumPitch(name) });
        totalBytes += audio.size;
      } catch (error) {
        rejected.push(`${name} — ${error.message || 'Fichier illisible.'}`);
      }
    }
  }
  return { sounds, rejected };
}
