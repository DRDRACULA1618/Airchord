export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
  }
}

export function sendJson(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...headers,
  });
  res.end(body);
}

export async function readBody(req, maxBytes = 1024 * 1024) {
  const tooLarge = () => new HttpError(413, 'La requête dépasse la taille autorisée.');
  if (Number(req.headers['content-length']) > maxBytes) throw tooLarge();

  const chunks = [];
  let length = 0;
  try {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      length += chunk.length;
      if (length > maxBytes) throw tooLarge();
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, 'La requête est incomplète.');
  }
  return Buffer.concat(chunks, length);
}

export async function readJson(req, maxBytes) {
  const type = req.headers['content-type']?.split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') {
    throw new HttpError(415, 'La requête doit contenir du JSON.');
  }

  const body = await readBody(req, maxBytes);
  let payload;
  try {
    payload = JSON.parse(body.toString('utf8'));
  } catch {
    throw new HttpError(400, 'Le JSON de la requête est invalide.');
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new HttpError(400, 'La requête doit contenir un objet JSON.');
  }
  return payload;
}
