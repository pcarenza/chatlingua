// Holds encrypted files (stickers for now) until the other person has saved them. The server never sees what is in them.
//
// All requests use the same cookie as /api/contacts. Errors are JSON with a "code".
//   POST   /api/files/<id>                  { to, size, parts }   starts or continues an upload; answers { missing: [part] }
//   PUT    /api/files/<id>/<part>           raw bytes             saves one part
//   GET    /api/files/<sender>/<id>/<part>  the recipient reads one part
//   DELETE /api/files/<sender>/<id>         the sender or the recipient deletes it
// "size" is the encrypted size: every part is its plain length plus 16 bytes, and a part holds up to 1,000,000 plain bytes.
// A message that comes with a file is sent with file: true; see messages.js.

const codePattern = /^[a-f0-9]{12}$/;
const uuidPattern = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export const fileLimits = {
  part: 1_000_000,
  tag: 16,
  // Plain bytes in one file.
  file: 10_000_000,
  // Declared (encrypted) bytes and files waiting for one recipient, and in total.
  perRecipient: 100_000_000,
  filesPerRecipient: 200,
  total: 2_000_000_000,
  life: 7 * 86_400_000,
};

const json = (value, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
const refuse = (code, status) => json({ code }, status);
const notFound = () => refuse('not-found', 404);

export class FileService {
  constructor(ctx, contacts, messages) {
    this.sql = ctx.storage.sql;
    this.ctx = ctx;
    this.contacts = contacts;
    this.messages = messages;
    const { sql } = this;
    sql.exec(`CREATE TABLE IF NOT EXISTS files (sender TEXT NOT NULL, id TEXT NOT NULL, recipient TEXT NOT NULL, size INTEGER NOT NULL,
      parts INTEGER NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY (sender, id))`);
    sql.exec('CREATE INDEX IF NOT EXISTS files_recipient ON files(recipient)');
    sql.exec('CREATE INDEX IF NOT EXISTS files_expires ON files(expires)');
    sql.exec('CREATE TABLE IF NOT EXISTS file_parts (sender TEXT NOT NULL, id TEXT NOT NULL, part INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (sender, id, part))');
  }

  all(query, ...bindings) {
    return this.sql.exec(query, ...bindings).toArray();
  }

  first(query, ...bindings) {
    return this.all(query, ...bindings)[0];
  }

  async fetch(request) {
    const profile = this.contacts.profile(request)?.code;
    if (!profile) return refuse('unauthorized', 401);
    const response = await this.handle(request, profile).catch(() => refuse('invalid', 400));
    response.headers.set('Cache-Control', 'no-store');
    if (response.ok) response.headers.set('Set-Cookie', this.contacts.renewalHeaders(request)['Set-Cookie']);
    return response;
  }

  async handle(request, profile) {
    const { method } = request;
    const path = new URL(request.url).pathname.split('/').slice(3);
    const [first, second, third] = path;
    if (method === 'POST' && path.length === 1) return this.start(request, profile, first);
    if (method === 'PUT' && path.length === 2) return this.put(request, profile, first, second);
    if (method === 'GET' && path.length === 3) return this.read(profile, first, second, third);
    if (method === 'DELETE' && path.length === 2) return this.remove(profile, first, second);
    return notFound();
  }

  // A file that is still wanted. One past its time is as good as gone.
  find(sender, id) {
    const file = this.first('SELECT * FROM files WHERE sender = ? AND id = ?', sender, id);
    return file && file.expires > Date.now() ? file : undefined;
  }

  drop(sender, id) {
    this.sql.exec('DELETE FROM file_parts WHERE sender = ? AND id = ?', sender, id);
    this.sql.exec('DELETE FROM files WHERE sender = ? AND id = ?', sender, id);
  }

  async start(request, profile, id) {
    let body;
    try { body = JSON.parse(new TextDecoder().decode(await readUpTo(request.body, 1000) ?? new Uint8Array(0))); } catch { return refuse('invalid', 400); }
    const { to, size, parts } = body ?? {};
    if (!uuidPattern.test(id) || !codePattern.test(to) || !Number.isSafeInteger(size) || !Number.isSafeInteger(parts)) return refuse('invalid', 400);
    const { part, tag } = fileLimits;
    const plain = size - parts * tag;
    if (parts < 1 || plain < 1 || parts !== Math.ceil(plain / part)) return refuse('invalid', 400);
    const blocked = this.messages.blocked(profile, to);
    if (blocked) return refuse(blocked, 403);

    const now = Date.now();
    const known = this.find(profile, id);
    if (known && known.recipient === to && known.size === size && known.parts === parts) return json({ missing: this.missing(known) });
    // Different details for the same ID: whatever was uploaded is useless.
    this.drop(profile, id);
    const waiting = this.first('SELECT count(*) AS files, coalesce(sum(size), 0) AS size FROM files WHERE recipient = ? AND expires > ?', to, now);
    const stored = this.first('SELECT coalesce(sum(size), 0) AS size FROM files WHERE expires > ?', now).size;
    if (plain > fileLimits.file || waiting.files >= fileLimits.filesPerRecipient ||
        waiting.size + size > fileLimits.perRecipient || stored + size > fileLimits.total) return refuse('full', 507);
    this.sql.exec('INSERT INTO files (sender, id, recipient, size, parts, created, expires) VALUES (?, ?, ?, ?, ?, ?, ?)',
      profile, id, to, size, parts, now, now + fileLimits.life);
    this.ctx.waitUntil(this.messages.scheduleCleanup());
    return json({ missing: this.missing({ sender: profile, id, parts }) });
  }

  missing({ sender, id, parts }) {
    const have = new Set(this.all('SELECT part FROM file_parts WHERE sender = ? AND id = ?', sender, id).map(row => row.part));
    return Array.from({ length: parts }, (_, part) => part).filter(part => !have.has(part));
  }

  // How long the encrypted part is: a full one, or what is left for the last.
  lengthOf({ size, parts }, part) {
    const full = fileLimits.part + fileLimits.tag;
    return part < parts - 1 ? full : size - (parts - 1) * full;
  }

  async put(request, profile, id, number) {
    const file = uuidPattern.test(id) && this.find(profile, id);
    if (!file) return notFound();
    const part = /^\d{1,3}$/.test(number) ? Number(number) : -1;
    if (part < 0 || part >= file.parts) return notFound();
    const blocked = this.messages.blocked(profile, file.recipient);
    if (blocked) return refuse(blocked, 403);
    const length = this.lengthOf(file, part);
    const declared = request.headers.get('Content-Length');
    if (declared !== null && Number(declared) !== length) return refuse('wrong-length', 400);
    const data = await readUpTo(request.body, length);
    if (data?.length !== length) return refuse('wrong-length', 400);
    // Deleted or restarted while the body was arriving.
    const current = this.find(profile, id);
    if (!current || current.created !== file.created) return notFound();
    this.sql.exec('INSERT OR REPLACE INTO file_parts (sender, id, part, data) VALUES (?, ?, ?, ?)', profile, id, part, data);
    return json({});
  }

  read(profile, sender, id, number) {
    const file = codePattern.test(sender) && uuidPattern.test(id) && this.find(sender, id);
    if (!file || file.recipient !== profile) return notFound();
    const blocked = this.messages.blocked(profile, sender);
    if (blocked) return refuse(blocked, 403);
    const part = /^\d{1,3}$/.test(number) ? Number(number) : -1;
    const row = this.first('SELECT data FROM file_parts WHERE sender = ? AND id = ? AND part = ?', sender, id, part);
    if (!row) return notFound();
    return new Response(row.data, { headers: { 'Content-Type': 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' } });
  }

  remove(profile, sender, id) {
    if (!codePattern.test(sender) || !uuidPattern.test(id)) return notFound();
    const file = this.first('SELECT recipient FROM files WHERE sender = ? AND id = ?', sender, id);
    // Gone already is fine for the sender. For anyone else it can't be told apart from a file that isn't theirs.
    if (!file) return sender === profile ? json({}) : notFound();
    if (sender !== profile && file.recipient !== profile) return notFound();
    this.drop(sender, id);
    return json({});
  }

  // The complete upload from this sender to this recipient, or undefined. Its message must not outlive it.
  complete(sender, id, recipient) {
    const file = this.find(sender, id);
    if (!file || file.recipient !== recipient || this.missing(file).length) return;
    return file;
  }

  // Deletes what has waited too long.
  cleanUp(now) {
    for (const { sender, id } of this.all('SELECT sender, id FROM files WHERE expires <= ?', now)) this.drop(sender, id);
  }

  nextExpiry() {
    return this.first('SELECT min(expires) AS next FROM files').next;
  }
}

// Reads a body, but gives up as soon as it is longer than it should be.
async function readUpTo(stream, length) {
  if (!stream) return new Uint8Array(0);
  const data = new Uint8Array(length);
  let filled = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return data.subarray(0, filled);
    if (filled + value.length > length) {
      reader.cancel().catch(() => {});
      return;
    }
    data.set(value, filled);
    filled += value.length;
  }
}
