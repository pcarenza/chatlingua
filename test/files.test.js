// File upload and download rules, run against an in-memory SQLite database with fake sockets and a fake clock.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, mock, test } from 'node:test';
import { ContactService } from '../contacts.js';
import { FileService, fileLimits } from '../files.js';
import { MessageService } from '../messages.js';

const day = 86_400_000;
const { part: partSize, tag } = fileLimits;
const newKey = () => Buffer.concat([Buffer.from([4]), randomBytes(64)]).toString('base64url');

class FakeSocket {
  readyState = 1;
  frames = [];
  serializeAttachment(value) { this.attachment = structuredClone(value); }
  deserializeAttachment() { return structuredClone(this.attachment); }
  send(text) { this.frames.push(JSON.parse(text)); }
  close() { this.readyState = 3; }
  take(type) {
    const taken = this.frames.filter(frame => !type || frame.type === type);
    this.frames = [];
    return taken;
  }
}

let db, service, files, sockets, alarm, waits;

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date'], now: Date.UTC(2027, 0, 1) });
  db = new DatabaseSync(':memory:');
  sockets = [];
  alarm = null;
  waits = [];
  const sql = { exec(query, ...bindings) {
    const rows = db.prepare(query).all(...bindings).map(row => ({ ...row }));
    return { toArray: () => rows };
  } };
  const ctx = {
    storage: { sql, getAlarm: async () => alarm, setAlarm: async time => { alarm = time; } },
    getWebSockets: tag => sockets.filter(socket => socket.tag === tag && socket.readyState === 1),
    waitUntil: promise => waits.push(promise),
    getWebSocketAutoResponseTimestamp: () => null,
  };
  const contacts = new ContactService(sql, { read: () => undefined }, () => Response.json({}), {}, promise => waits.push(promise));
  service = new MessageService(ctx, contacts);
  files = service.files = new FileService(ctx, contacts, service);
});

function person() {
  const code = randomBytes(6).toString('hex');
  const token = randomBytes(24).toString('hex');
  db.prepare('INSERT INTO profiles (code, token) VALUES (?, ?)').run(code, token);
  return { code, token, device: randomUUID(), key: newKey() };
}
const save = (owner, other) => db.prepare('INSERT INTO contacts (owner, code, label) VALUES (?, ?, ?)').run(owner.code, other.code, 'Friend');
function friends() {
  const pair = [person(), person()];
  save(pair[0], pair[1]);
  save(pair[1], pair[0]);
  return pair;
}
const stored = () => db.prepare('SELECT count(*) AS n FROM files').get().n;
const storedParts = () => db.prepare('SELECT count(*) AS n FROM file_parts').get().n;

const call = (who, method, path, { body, headers, json } = {}) => files.fetch(new Request('https://test/api/files' + path, {
  method, headers: { Cookie: who ? '__Host-chatlingua=' + who.token : '', ...headers },
  body: json ? JSON.stringify(json) : body, duplex: 'half',
}));
// What the request would be for plain bytes of this length.
const describe = plain => {
  const parts = Math.ceil(plain / partSize);
  return { size: plain + parts * tag, parts };
};
const partLength = (plain, part) => Math.min(partSize, plain - part * partSize) + tag;
const start = (who, to, plain, id = randomUUID()) => call(who, 'POST', '/' + id, { json: { to: to.code, ...describe(plain) } }).then(async response => ({ id, response, data: await response.json() }));
const put = (who, id, part, length) => call(who, 'PUT', '/' + id + '/' + part, { body: randomBytes(length) });
const putAll = async (who, id, plain) => {
  for (let part = 0; part < describe(plain).parts; part++) assert.equal((await put(who, id, part, partLength(plain, part))).status, 200);
};

// Stands in for the server: both people have opened chat, and the sender's socket is open.
function chatting(ana, ben) {
  const connect = (who, open = true) => {
    const socket = new FakeSocket();
    socket.tag = who.code;
    socket.serializeAttachment({ profile: who.code });
    sockets.push(socket);
    service.receive(socket, JSON.stringify({ type: 'hello', device: who.device, key: who.key }));
    if (!open) socket.close();
    return socket;
  };
  connect(ben, false);
  const socket = connect(ana);
  socket.take();
  return { socket, connect };
}
const tell = (socket, type, frame) => service.receive(socket, JSON.stringify({ type, ...frame }));
const message = (to, extra) => ({ id: randomUUID(), to: to.code, device: to.device, body: '1.aXY.c2VjcmV0', ...extra });

test('an upload can be started, continued and repeated', async () => {
  const [ana, ben] = friends();
  const plain = 2_500_000;
  const { id, response, data } = await start(ana, ben, plain);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(data, { missing: [0, 1, 2] });
  assert.equal((await put(ana, id, 1, partLength(plain, 1))).status, 200);
  assert.equal((await put(ana, id, 1, partLength(plain, 1))).status, 200, 'repeating a part is safe');
  assert.deepEqual((await start(ana, ben, plain, id)).data, { missing: [0, 2] }, 'continues where it stopped');
  assert.deepEqual((await start(ana, ben, plain, id)).data, { missing: [0, 2] });
  assert.equal(storedParts(), 1);
  await putAll(ana, id, plain);
  assert.deepEqual((await start(ana, ben, plain, id)).data, { missing: [] });
  assert.equal(stored(), 1);

  const other = await start(ana, ben, 1_000_000, id);
  assert.deepEqual(other.data, { missing: [0] }, 'different details start over');
  assert.equal(storedParts(), 0);
  assert.equal(stored(), 1);
});

test('the recipient reads parts as plain downloads, and only the sender can write them', async () => {
  const [ana, ben] = friends();
  const { id } = await start(ana, ben, 10);
  const bytes = randomBytes(26);
  assert.equal((await call(ana, 'PUT', '/' + id + '/0', { body: bytes })).status, 200);
  const downloaded = await call(ben, 'GET', '/' + ana.code + '/' + id + '/0');
  assert.equal(downloaded.status, 200);
  assert.equal(downloaded.headers.get('Content-Type'), 'application/octet-stream');
  assert.equal(downloaded.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), bytes);
  assert.equal((await call(ben, 'GET', '/' + ana.code + '/' + id + '/1')).status, 404, 'no such part');
  assert.equal((await put(ben, id, 0, 26)).status, 404, 'the recipient has no file of that ID to write');
});

test('refuses parts of the wrong length and stops reading a body that is too long', async () => {
  const [ana, ben] = friends();
  const plain = 1_500_000;
  const { id } = await start(ana, ben, plain);
  for (const length of [0, 1, partLength(plain, 0) - 1, partLength(plain, 0) + 1]) {
    const response = await put(ana, id, 0, length);
    assert.deepEqual([response.status, (await response.json()).code], [400, 'wrong-length'], 'length ' + length);
  }
  assert.equal((await put(ana, id, 1, partLength(plain, 0))).status, 400, 'the last part is shorter');
  assert.equal((await put(ana, id, 2, 20)).status, 404, 'no such part');
  assert.equal((await put(ana, id, '01x', 20)).status, 404);
  assert.equal(storedParts(), 0);

  let pulled = 0;
  const endless = new ReadableStream({ pull(controller) { pulled++; controller.enqueue(new Uint8Array(100_000)); } }, { highWaterMark: 0 });
  const response = await call(ana, 'PUT', '/' + id + '/1', { body: endless });
  assert.equal(response.status, 400);
  assert.ok(pulled <= 7, 'stopped after ' + pulled + ' chunks');
  assert.equal(storedParts(), 0);
});

test('refuses details that do not agree', async () => {
  const [ana, ben] = friends();
  const post = (id, json) => call(ana, 'POST', '/' + id, { json });
  const good = describe(1_000_000);
  const cases = [
    [randomUUID(), { to: ben.code, size: good.size, parts: 2 }],
    [randomUUID(), { to: ben.code, size: good.size + 1, parts: 1 }],
    [randomUUID(), { to: ben.code, size: tag, parts: 1 }],
    [randomUUID(), { to: ben.code, size: good.size, parts: 0 }],
    [randomUUID(), { to: ben.code, size: '1000016', parts: 1 }],
    [randomUUID(), { to: 'nobody', ...good }],
    ['not-an-id', { to: ben.code, ...good }],
  ];
  for (const [id, json] of cases) {
    const response = await post(id, json);
    assert.deepEqual([response.status, (await response.json()).code], [400, 'invalid'], JSON.stringify(json));
  }
  const response = await call(ana, 'POST', '/' + randomUUID(), { body: 'not json' });
  assert.equal(response.status, 400);
  assert.equal(stored(), 0);
});

test('size limits and quotas count what was declared, finished or not', async () => {
  const [ana, ben] = friends();
  const full = async (plain, who = ana, to = ben) => {
    const { response, data } = await start(who, to, plain);
    return [response.status, data.code];
  };
  assert.deepEqual(await full(fileLimits.file + 1), [507, 'full'], 'one file');
  assert.deepEqual(await full(fileLimits.file), [200, undefined]);
  db.exec('DELETE FROM files');

  for (let i = 0; i < 9; i++) assert.equal((await start(ana, ben, fileLimits.file)).response.status, 200);
  assert.deepEqual(await full(fileLimits.file), [507, 'full'], '100 MB for one recipient, though nothing was uploaded yet');
  assert.deepEqual(await full(1_000_000), [200, undefined], 'smaller ones still fit');
  const carl = person();
  save(ana, carl);
  save(carl, ana);
  assert.deepEqual(await full(fileLimits.file, ana, carl), [200, undefined], 'another recipient has room');
  db.exec('DELETE FROM files');

  for (let i = 0; i < fileLimits.filesPerRecipient; i++) {
    db.prepare('INSERT INTO files VALUES (?, ?, ?, ?, ?, ?, ?)').run(ana.code, randomUUID(), ben.code, 17, 1, Date.now(), Date.now() + day);
  }
  assert.deepEqual(await full(1), [507, 'full'], '200 files');
  const stranger = person();
  save(ana, stranger);
  save(stranger, ana);
  db.exec('DELETE FROM files');
  db.prepare('INSERT INTO files VALUES (?, ?, ?, ?, ?, ?, ?)').run(ana.code, randomUUID(), stranger.code, 1_999_999_990, 1, Date.now(), Date.now() + day);
  assert.deepEqual(await full(1, ana, ben), [507, 'full'], '2 GB on the server');
  db.exec('DELETE FROM files');
  assert.deepEqual(await full(1), [200, undefined], 'deleted files free their space');
});

test('both people must have saved each other', async () => {
  const [ana, ben] = friends();
  const eve = person();
  const stranger = await start(ana, eve, 10);
  assert.deepEqual([stranger.response.status, stranger.data.code], [403, 'not-contact']);
  save(ana, eve);
  const oneWay = await start(ana, eve, 10);
  assert.deepEqual([oneWay.response.status, oneWay.data.code], [403, 'not-mutual']);
  assert.equal(stored(), 0);

  const { id } = await start(ana, ben, 10);
  db.prepare('DELETE FROM contacts WHERE owner = ? AND code = ?').run(ben.code, ana.code);
  const refused = await put(ana, id, 0, 26);
  assert.deepEqual([refused.status, (await refused.json()).code], [403, 'not-mutual']);
  const read = await call(ben, 'GET', '/' + ana.code + '/' + id + '/0');
  assert.deepEqual([read.status, (await read.json()).code], [403, 'not-contact']);
});

test('someone else gets the same 404 whether or not the file exists', async () => {
  const [ana, ben] = friends();
  const eve = person();
  save(eve, ana);
  save(ana, eve);
  const { id } = await start(ana, ben, 10);
  await put(ana, id, 0, 26);
  const missing = randomUUID();
  const answers = [];
  for (const [who, sender, file] of [[eve, ana, id], [eve, ana, missing], [ana, ana, id], [ana, ana, missing], [ben, ben, id]]) {
    const response = await call(who, 'GET', '/' + sender.code + '/' + file + '/0');
    answers.push([response.status, await response.text()]);
  }
  assert.ok(answers.every(([status, text]) => status === 404 && text === answers[0][1]), JSON.stringify(answers));
  assert.equal((await put(eve, id, 0, 26)).status, 404);
  assert.equal((await call(eve, 'DELETE', '/' + ana.code + '/' + id)).status, 404);
  assert.equal((await call(eve, 'DELETE', '/' + ana.code + '/' + missing)).status, 404);
  assert.equal(stored(), 1, 'it is still there');
  assert.equal((await call(undefined, 'GET', '/' + ana.code + '/' + id + '/0')).status, 401, 'no sign-in');
  assert.equal((await call(ana, 'GET', '/' + ana.code + '/' + id)).status, 404);
  assert.equal((await call(ana, 'PATCH', '/' + id)).status, 404);
});

test('either person can delete a file, and deleting twice is fine', async () => {
  const [ana, ben] = friends();
  for (const who of [ana, ben]) {
    const { id } = await start(ana, ben, 10);
    await put(ana, id, 0, 26);
    assert.equal((await call(who, 'DELETE', '/' + ana.code + '/' + id)).status, 200);
    assert.deepEqual([stored(), storedParts()], [0, 0]);
    assert.equal((await call(ana, 'DELETE', '/' + ana.code + '/' + id)).status, 200, 'the sender may repeat it');
    assert.equal((await call(ben, 'GET', '/' + ana.code + '/' + id + '/0')).status, 404);
    assert.equal((await call(ben, 'DELETE', '/' + ana.code + '/' + id)).status, 404, 'the recipient is told nothing more than that it is gone');
  }
});

test('files expire after 7 days and cleanUp removes them and their message', async () => {
  const [ana, ben] = friends();
  const { socket } = chatting(ana, ben);
  const { id } = await start(ana, ben, 10);
  await put(ana, id, 0, 26);
  await Promise.all(waits);
  assert.equal(alarm, Date.now() + fileLimits.life, 'the cleanup is scheduled for it');

  mock.timers.tick(fileLimits.life - 1000);
  assert.equal((await call(ben, 'GET', '/' + ana.code + '/' + id + '/0')).status, 200);
  mock.timers.tick(2000);
  assert.equal((await call(ben, 'GET', '/' + ana.code + '/' + id + '/0')).status, 404, 'too late even before the cleanup ran');
  assert.equal((await put(ana, id, 0, 26)).status, 404);
  assert.deepEqual([stored(), storedParts()], [1, 1]);
  await service.cleanUp();
  assert.deepEqual([stored(), storedParts()], [0, 0]);

  // Starting again is a new upload.
  const again = await start(ana, ben, 10, id);
  assert.deepEqual(again.data, { missing: [0] });
  assert.equal(socket.take('receipts').length, 0);
});

test('a message with a file needs a complete upload, and expires with it', async () => {
  const [ana, ben] = friends();
  const { socket, connect } = chatting(ana, ben);
  const plain = 1_200_000;
  const { id } = await start(ana, ben, plain);
  const sent = message(ben, { id, file: true });

  tell(socket, 'send', sent);
  assert.deepEqual(socket.take(), [{ type: 'error', code: 'file-missing', id, profile: ben.code }], 'nothing was uploaded');
  await put(ana, id, 0, partLength(plain, 0));
  tell(socket, 'send', sent);
  assert.equal(socket.take('error')[0].code, 'file-missing', 'half of it');
  assert.equal(db.prepare('SELECT count(*) AS n FROM messages').get().n, 0);

  const other = person();
  save(ana, other);
  save(other, ana);
  connect(other).take();
  await put(ana, id, 1, partLength(plain, 1));
  tell(socket, 'send', { ...sent, to: other.code, device: other.device });
  assert.equal(socket.take('error')[0].code, 'file-missing', 'the file is for someone else');
  assert.equal((await call(ana, 'DELETE', '/' + ana.code + '/' + randomUUID())).status, 200);

  mock.timers.tick(2 * day);
  tell(socket, 'send', sent);
  assert.equal(socket.take('sent').length, 1);
  const row = db.prepare('SELECT expires FROM messages WHERE id = ?').get(id);
  assert.equal(row.expires, db.prepare('SELECT expires FROM files WHERE id = ?').get(id).expires, 'the message goes when the file does');
  assert.equal(row.expires, Date.now() + fileLimits.life - 2 * day);

  tell(socket, 'send', sent);
  assert.equal(socket.take('sent').length, 1, 'a repeat is confirmed again');
  assert.equal(db.prepare('SELECT count(*) AS n FROM messages').get().n, 1);

  mock.timers.tick(5 * day + 1);
  await service.cleanUp();
  assert.deepEqual([stored(), storedParts(), db.prepare('SELECT count(*) AS n FROM messages').get().n], [0, 0, 0]);
  const expired = socket.take('receipts').flatMap(frame => frame.receipts);
  assert.deepEqual(expired.map(({ id: expiredId, state }) => [expiredId, state]), [[id, 'expired']], 'the sender can try again');
});

test('a message without the file flag is not held up by files, and its notification still works', async () => {
  const [ana, ben] = friends();
  const { socket } = chatting(ana, ben);
  const plain = message(ben);
  tell(socket, 'send', plain);
  assert.equal(socket.take('sent').length, 1);
  const { id } = await start(ana, ben, 10);
  await put(ana, id, 0, 26);
  tell(socket, 'send', message(ben, { id, file: false }));
  assert.equal(socket.take('sent').length, 1, 'only file: true asks for the upload');
  const expires = db.prepare('SELECT expires FROM messages WHERE id = ?').get(id).expires;
  assert.equal(expires, Date.now() + 30 * day);
});
