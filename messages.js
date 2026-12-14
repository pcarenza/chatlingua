// Stores and forwards encrypted one-to-one messages. The server never sees message text.
//
// Every frame is JSON over one WebSocket per open app ("ping" is answered with "pong" without waking the server).
//
// App to server:
//   hello          { device, key }                       must be first
//   keys           { profile }                           asks for a contact's devices
//   send           { id, to, device, body, quiet?, file? } one encrypted copy for one device; quiet: an edit or delete, so no notification;
//                                                         file: the message comes with a file (files.js), which must be completely uploaded
//   visible        { visible }                           whether the app is on screen; if not, messages also make a notification
//   received       { messages: [{ from, id }] }          only after saving them
//   read           { messages: [{ from, id }] }
//   receipts-saved { receipts: [{ id, to, device, state }] }
// Server to app:
//   ready          { profile, devices }
//   keys           { profile, devices: [{ id, key }] }   also sent unasked when a contact's device changes
//   sent           { id, to, device, at }                the server has it (one tick)
//   message        { id, from, device, key, body, at }   device and key are the sender's
//   receipts       { receipts: [{ id, to, device, state, at }] }
//   read-saved     { messages }
//   calls          {}                                    a call started or stopped ringing; the contact list says which
//   error          { code, id?, profile?, devices?, retry? }   file-missing: no complete upload for this message
// Receipt states: delivered, read, expired (waited too long), resend (that device is gone; encrypt for the new one).

const codePattern = /^[a-f0-9]{12}$/;
const uuidPattern = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
// An uncompressed P-256 public key: 65 bytes starting with 4, as base64url.
const keyPattern = /^B[A-Za-z0-9_-]{86}$/;
// The encryption version, then opaque base64url parts.
const bodyPattern = /^[1-9]\d{0,2}(\.[A-Za-z0-9_-]+)+$/;
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);

const day = 86_400_000;
export const limits = {
  // Fits 4,000 characters of any language once encrypted. Only the app can count the characters themselves.
  body: 24_000,
  frame: 32_000,
  batch: 100,
  perMinute: 60,
  waiting: 1000,
  receipts: 5000,
  // Messages sent to a device before it confirms earlier ones.
  window: 50,
  // A profile belongs to one browser or app for now, so a new device replaces the old one.
  devices: 1,
  sockets: 10,
  // The app pings every 30 seconds, so one that has been silent longer than this may be gone.
  visibleFor: 70_000,
  // How long an app on screen has to confirm a message before there is a notification after all.
  confirmWithin: 10_000,
  messageLife: 30 * day,
  receiptLife: 90 * day,
};

const actions = new Map(Object.entries({ keys: 'keys', send: 'send', received: 'settle', read: 'settle', 'receipts-saved': 'receiptsSaved', visible: 'visible' }));

export class MessageService {
  constructor(ctx, contacts) {
    this.ctx = ctx;
    this.sql = ctx.storage.sql;
    this.contacts = contacts;
    this.unconfirmed = new Map();
    const { sql } = this;
    sql.exec('CREATE TABLE IF NOT EXISTS devices (profile TEXT NOT NULL, id TEXT NOT NULL, key TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY (profile, id))');
    // AUTOINCREMENT matters: each socket remembers the last seq it was sent, so numbers must never be reused.
    sql.exec(`CREATE TABLE IF NOT EXISTS messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL,
      sender TEXT NOT NULL, sender_device TEXT NOT NULL, sender_key TEXT NOT NULL, recipient TEXT NOT NULL, device TEXT NOT NULL,
      body TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, UNIQUE (sender, id, recipient, device))`);
    sql.exec('CREATE INDEX IF NOT EXISTS messages_recipient ON messages(recipient, device, seq)');
    sql.exec('CREATE INDEX IF NOT EXISTS messages_expires ON messages(expires)');
    sql.exec(`CREATE TABLE IF NOT EXISTS receipts (sender TEXT NOT NULL, id TEXT NOT NULL, recipient TEXT NOT NULL, device TEXT NOT NULL,
      state TEXT NOT NULL, sent INTEGER, expires INTEGER NOT NULL, PRIMARY KEY (sender, id, recipient, device))`);
    sql.exec('CREATE INDEX IF NOT EXISTS receipts_expires ON receipts(expires)');
    sql.exec('CREATE TABLE IF NOT EXISTS message_rates (profile TEXT PRIMARY KEY, started INTEGER NOT NULL, count INTEGER NOT NULL)');
  }

  all(query, ...bindings) {
    return this.sql.exec(query, ...bindings).toArray();
  }

  first(query, ...bindings) {
    return this.all(query, ...bindings)[0];
  }

  // Opens the WebSocket. Browsers always send Origin here, so a missing one is refused too.
  connect(request) {
    const refuse = (message, status) => Response.json({ error: message }, { status, headers: { 'Cache-Control': 'no-store' } });
    if (request.headers.get('Origin') !== new URL(request.url).origin) return refuse('Message access denied.', 403);
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return refuse('Expected a WebSocket.', 426);
    const profile = this.contacts.profile(request)?.code;
    if (!profile) return refuse('Set up your contact code first.', 401);
    const open = this.ctx.getWebSockets(profile);
    if (open.length >= limits.sockets) for (const socket of open) this.close(socket, 4001, 'replaced');
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [profile]);
    server.serializeAttachment({ profile });
    return new Response(null, { status: 101, webSocket: client, headers: this.contacts.renewalHeaders(request) });
  }

  receive(socket, data) {
    if (typeof data !== 'string' || data.length > limits.frame) return this.close(socket, 1009, 'too large');
    let frame;
    try { frame = JSON.parse(data); } catch { /* reported below */ }
    const state = socket.deserializeAttachment();
    if (frame?.type === 'hello' && !state.device) return this.hello(socket, state, frame);
    const action = state.device && actions.get(frame?.type);
    if (!action) return this.error(socket, 'invalid');
    this[action](socket, state, frame);
  }

  hello(socket, { profile }, { device, key }) {
    if (!matches(uuidPattern, device) || !matches(keyPattern, key)) return this.error(socket, 'invalid');
    const known = this.first('SELECT key FROM devices WHERE profile = ? AND id = ?', profile, device);
    // A new key needs a new device ID, so messages for the old key can't be mistaken for readable ones.
    if (known && known.key !== key) return this.error(socket, 'device-key');
    if (!known) {
      this.sql.exec('INSERT INTO devices (profile, id, key, created) VALUES (?, ?, ?, ?)', profile, device, key, Date.now());
      const removed = this.all(`DELETE FROM devices WHERE profile = ? AND id NOT IN
        (SELECT id FROM devices WHERE profile = ? ORDER BY created DESC, rowid DESC LIMIT ?) RETURNING id`, profile, profile, limits.devices);
      for (const { id } of removed) {
        this.fail(this.all('DELETE FROM messages WHERE recipient = ? AND device = ? RETURNING *', profile, id), 'resend');
      }
    }
    const devices = this.devices(profile);
    for (const other of this.ctx.getWebSockets(profile)) {
      const previous = other.deserializeAttachment()?.device;
      if (other !== socket && previous && (previous === device || !devices.some(({ id }) => id === previous))) {
        this.close(other, 4001, 'replaced');
      }
    }
    socket.serializeAttachment({ profile, device, cursor: 0 });
    this.reply(socket, { type: 'ready', profile, devices });
    const receipts = this.all('SELECT id, recipient, device, state, sent FROM receipts WHERE sender = ? ORDER BY rowid', profile);
    for (let start = 0; start < receipts.length; start += limits.batch) {
      this.sendReceipts([socket], receipts.slice(start, start + limits.batch));
    }
    this.deliver(profile);
    if (!known) {
      const mutual = this.all(`SELECT mine.code FROM contacts AS mine JOIN contacts AS theirs
        ON theirs.owner = mine.code AND theirs.code = mine.owner WHERE mine.owner = ?`, profile);
      for (const { code } of mutual) {
        for (const contact of this.active(code)) this.reply(contact, { type: 'keys', profile, devices });
      }
    }
  }

  keys(socket, state, { profile }) {
    if (!matches(codePattern, profile)) return this.error(socket, 'invalid');
    const blocked = this.blocked(state.profile, profile);
    if (blocked) return this.error(socket, blocked, { profile });
    this.reply(socket, { type: 'keys', profile, devices: this.devices(profile) });
  }

  visible(socket, state, { visible }) {
    if (typeof visible !== 'boolean') return this.error(socket, 'invalid');
    socket.serializeAttachment({ ...state, visible: visible ? Date.now() : 0 });
  }

  // Whether someone seems to have the app on screen. A connection alone doesn't say so: Android keeps those of hidden apps.
  watching(profile) {
    return this.active(profile).some(socket => {
      const { visible } = socket.deserializeAttachment();
      const answered = this.ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? 0;
      return visible && Date.now() - Math.max(visible, answered) < limits.visibleFor;
    });
  }

  notify(profile, from, id) {
    if (!this.watching(profile)) return this.contacts.pushMessage(profile, from, id);
    // The connection may have just died, so make sure the message really arrives.
    this.unconfirmed.set(from + id, setTimeout(() => {
      this.unconfirmed.delete(from + id);
      if (this.first('SELECT 1 AS found FROM messages WHERE sender = ? AND id = ? AND recipient = ?', from, id, profile)) {
        this.contacts.pushMessage(profile, from, id);
      }
    }, limits.confirmWithin));
  }

  send(socket, state, { id, to, device, body, quiet, file }) {
    if (!matches(uuidPattern, id) || !matches(codePattern, to) || !matches(uuidPattern, device)) return this.error(socket, 'invalid');
    const refuse = (code, details) => this.error(socket, code, { id, profile: to, ...details });
    if (typeof body === 'string' && body.length > limits.body) return refuse('too-long');
    if (!matches(bodyPattern, body)) return refuse('invalid');
    const now = Date.now();
    const copy = [state.profile, id, to, device];
    const confirm = at => this.reply(socket, { type: 'sent', id, to, device, at });

    // A retry of something already accepted is confirmed again, never stored twice.
    const waiting = this.first('SELECT created FROM messages WHERE sender = ? AND id = ? AND recipient = ? AND device = ?', ...copy);
    if (waiting) return confirm(waiting.created);
    const receipt = this.first('SELECT state, sent FROM receipts WHERE sender = ? AND id = ? AND recipient = ? AND device = ?', ...copy);
    if (receipt?.state === 'delivered' || receipt?.state === 'read') return confirm(receipt.sent ?? now);

    const own = this.first('SELECT key FROM devices WHERE profile = ? AND id = ?', state.profile, state.device);
    if (!own) return this.close(socket, 4001, 'replaced');
    const blocked = this.blocked(state.profile, to);
    if (blocked) return refuse(blocked);
    const devices = this.devices(to);
    // An empty list means this contact hasn't opened a version of the app with chat yet.
    if (!devices.some(target => target.id === device)) return refuse('device-changed', { devices });
    if (this.first('SELECT count(*) AS total FROM messages WHERE recipient = ?', to).total >= limits.waiting) return refuse('full');
    // The message goes when its file does, so nobody is left with a message they can't open.
    const upload = file === true && this.files?.complete(state.profile, id, to);
    if (file === true && !upload) return refuse('file-missing');
    const retry = this.overLimit(state.profile, now);
    if (retry) return refuse('rate', { retry });

    if (receipt) this.sql.exec('DELETE FROM receipts WHERE sender = ? AND id = ? AND recipient = ? AND device = ?', ...copy);
    this.sql.exec(`INSERT INTO messages (id, sender, sender_device, sender_key, recipient, device, body, created, expires)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, state.profile, state.device, own.key, to, device, body, now,
      upload ? Math.min(upload.expires, now + limits.messageLife) : now + limits.messageLife);
    confirm(now);
    this.ctx.waitUntil(this.scheduleCleanup());
    this.deliver(to);
    if (quiet !== true) this.notify(to, state.profile, id);
  }

  // The recipient saved (received) or opened (read) messages: drop the server's copy and tell the sender.
  settle(socket, { profile, device }, { type, messages }) {
    if (!Array.isArray(messages) || !messages.length || messages.length > limits.batch ||
        !messages.every(item => matches(codePattern, item?.from) && matches(uuidPattern, item?.id))) {
      return this.error(socket, 'invalid');
    }
    const state = type === 'read' ? 'read' : 'delivered';
    const changed = new Map();
    const allowed = new Map();
    for (const { from, id } of messages) {
      clearTimeout(this.unconfirmed.get(from + id));
      this.unconfirmed.delete(from + id);
      const removed = this.first('DELETE FROM messages WHERE recipient = ? AND device = ? AND sender = ? AND id = ? RETURNING created', profile, device, from, id);
      if (!removed) {
        // Normal for "read", which comes after the copy was deleted. Anything else is a repeat.
        if (state !== 'read') continue;
        if (!allowed.has(from)) {
          allowed.set(from, this.blocked(profile, from) ? 0
            : limits.receipts - this.first('SELECT count(*) AS total FROM receipts WHERE sender = ?', from).total);
        }
        if (allowed.get(from) <= 0) continue;
        allowed.set(from, allowed.get(from) - 1);
      }
      if (!changed.has(from)) changed.set(from, []);
      changed.get(from).push(this.record({ sender: from, id, recipient: profile, device, created: removed?.created }, state));
    }
    for (const [sender, receipts] of changed) this.sendReceipts(this.active(sender), receipts);
    if (state === 'read') this.reply(socket, { type: 'read-saved', messages: messages.map(({ from, id }) => ({ from, id })) });
    this.deliver(profile);
  }

  // Matching on the state keeps a newer "read" when the app confirms an older "delivered".
  receiptsSaved(socket, { profile }, { receipts }) {
    if (!Array.isArray(receipts) || receipts.length > limits.batch || !receipts.every(item => matches(uuidPattern, item?.id) &&
        matches(codePattern, item.to) && matches(uuidPattern, item.device) && typeof item.state === 'string')) {
      return this.error(socket, 'invalid');
    }
    for (const { id, to, device, state } of receipts) {
      this.sql.exec('DELETE FROM receipts WHERE sender = ? AND id = ? AND recipient = ? AND device = ? AND state = ?', profile, id, to, device, state);
    }
  }

  // Sends waiting messages in order, a limited number at a time. They stay stored until the device confirms them.
  deliver(profile) {
    for (const socket of this.active(profile)) {
      const state = socket.deserializeAttachment();
      const unconfirmed = this.first('SELECT count(*) AS total FROM messages WHERE recipient = ? AND device = ? AND seq <= ?',
        profile, state.device, state.cursor).total;
      if (unconfirmed >= limits.window) continue;
      const rows = this.all('SELECT * FROM messages WHERE recipient = ? AND device = ? AND seq > ? AND expires > ? ORDER BY seq LIMIT ?',
        profile, state.device, state.cursor, Date.now(), limits.window - unconfirmed);
      if (!rows.length) continue;
      for (const row of rows) {
        this.reply(socket, { type: 'message', id: row.id, from: row.sender, device: row.sender_device, key: row.sender_key, body: row.body, at: row.created });
      }
      socket.serializeAttachment({ ...state, cursor: rows.at(-1).seq });
    }
  }

  // Deletes what has waited too long and tells the senders. Runs from the Durable Object's alarm.
  async cleanUp() {
    const now = Date.now();
    this.sql.exec('DELETE FROM receipts WHERE expires <= ?', now);
    this.fail(this.all('DELETE FROM messages WHERE expires <= ? RETURNING *', now), 'expired');
    this.files?.cleanUp(now);
    await this.scheduleCleanup();
  }

  async scheduleCleanup() {
    const { next: stored } = this.first('SELECT min(expires) AS next FROM (SELECT min(expires) AS expires FROM messages UNION ALL SELECT min(expires) FROM receipts)');
    const next = [stored, this.files?.nextExpiry() ?? null].filter(time => time !== null).reduce((a, b) => Math.min(a, b), Infinity);
    // At most hourly, so a busy day doesn't turn into an alarm per message 30 days later.
    if (next === Infinity) return;
    const due = Math.max(next, Date.now() + 3_600_000);
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null || alarm > due) await this.ctx.storage.setAlarm(due);
  }

  // Records why removed messages never arrived.
  fail(rows, state) {
    const senders = new Map();
    for (const row of rows) {
      if (!senders.has(row.sender)) senders.set(row.sender, []);
      senders.get(row.sender).push(this.record(row, state));
    }
    for (const [sender, receipts] of senders) {
      for (let start = 0; start < receipts.length; start += limits.batch) {
        this.sendReceipts(this.active(sender), receipts.slice(start, start + limits.batch));
      }
    }
  }

  record({ sender, id, recipient, device, created }, state) {
    const sent = created ?? null;
    this.sql.exec('INSERT OR REPLACE INTO receipts (sender, id, recipient, device, state, sent, expires) VALUES (?, ?, ?, ?, ?, ?, ?)',
      sender, id, recipient, device, state, sent, Date.now() + limits.receiptLife);
    return { id, recipient, device, state, sent };
  }

  sendReceipts(sockets, rows) {
    const receipts = rows.map(({ id, recipient, device, state, sent }) => ({ id, to: recipient, device, state, at: sent }));
    for (const socket of sockets) this.reply(socket, { type: 'receipts', receipts });
  }

  callsChanged(profile) {
    for (const socket of this.active(profile)) this.reply(socket, { type: 'calls' });
  }

  contactAdded(owner, code) {
    if (this.blocked(owner, code)) return;
    for (const [recipient, profile] of [[owner, code], [code, owner]]) {
      const devices = this.devices(profile);
      for (const socket of this.active(recipient)) this.reply(socket, { type: 'keys', profile, devices });
    }
  }

  devices(profile) {
    return this.all('SELECT id, key FROM devices WHERE profile = ? ORDER BY created, rowid', profile);
  }

  // Both people must have saved each other. Returns why not, or undefined.
  blocked(profile, other) {
    const saved = (owner, code) => this.first('SELECT 1 AS found FROM contacts WHERE owner = ? AND code = ?', owner, code);
    if (!saved(profile, other)) return 'not-contact';
    if (!saved(other, profile)) return 'not-mutual';
  }

  // Counts one message. Returns how long to wait, in milliseconds, once the minute's allowance is used.
  overLimit(profile, now) {
    const rate = this.first('SELECT started, count FROM message_rates WHERE profile = ?', profile);
    const current = rate && now < rate.started + 60_000;
    if (current && rate.count >= limits.perMinute) return rate.started + 60_000 - now;
    this.sql.exec('INSERT OR REPLACE INTO message_rates (profile, started, count) VALUES (?, ?, ?)',
      profile, current ? rate.started : now, current ? rate.count + 1 : 1);
    return 0;
  }

  // Open sockets that have said hello.
  active(profile) {
    return this.ctx.getWebSockets(profile).filter(socket => socket.readyState === 1 && socket.deserializeAttachment()?.device);
  }

  error(socket, code, details) {
    this.reply(socket, { type: 'error', code, ...details });
  }

  // A socket can drop at any moment; whatever it missed is still stored.
  reply(socket, frame) {
    try { socket.send(JSON.stringify(frame)); } catch { /* closed */ }
  }

  close(socket, code, reason) {
    try { socket.close(code, reason); } catch { /* closed */ }
  }
}
