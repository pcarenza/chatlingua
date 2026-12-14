// Message delivery rules, run against an in-memory SQLite database with fake sockets and a fake clock.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, mock, test } from 'node:test';
import { ContactService } from '../contacts.js';
import { limits, MessageService } from '../messages.js';

const day = 86_400_000;
const newKey = () => Buffer.concat([Buffer.from([4]), randomBytes(64)]).toString('base64url');
const newDevice = () => ({ device: randomUUID(), key: newKey() });

class FakeSocket {
  readyState = 1;
  frames = [];
  serializeAttachment(value) { this.attachment = structuredClone(value); }
  deserializeAttachment() { return structuredClone(this.attachment); }
  send(text) {
    if (this.readyState !== 1) throw new Error('closed');
    this.frames.push(JSON.parse(text));
  }
  close(code) { this.readyState = 3; this.closed = code; }
  // Returns and clears what arrived, optionally only one type.
  take(type) {
    const taken = this.frames.filter(frame => !type || frame.type === type);
    this.frames = [];
    return taken;
  }
}

let db, service, contacts, sockets, alarm, waits, rooms, env;

function startService() {
  const sql = { exec(query, ...bindings) {
    const rows = db.prepare(query).all(...bindings).map(row => ({ ...row }));
    return { toArray: () => rows };
  } };
  const ctx = {
    storage: { sql, getAlarm: async () => alarm, setAlarm: async time => { alarm = time; } },
    getWebSockets: tag => sockets.filter(socket => socket.tag === tag && socket.readyState === 1),
    waitUntil: promise => waits.push(promise),
    getWebSocketAutoResponseTimestamp: socket => socket.answered ? new Date(socket.answered) : null,
  };
  contacts = new ContactService(sql, { read: id => rooms.get(id) }, () => Response.json({}), env, promise => waits.push(promise), () => {},
    profile => service.callsChanged(profile));
  service = new MessageService(ctx, contacts);
}

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date'], now: Date.UTC(2027, 0, 1) });
  db = new DatabaseSync(':memory:');
  sockets = [];
  alarm = null;
  waits = [];
  rooms = new Map();
  env = {};
  startService();
});

function person() {
  const code = randomBytes(6).toString('hex');
  db.prepare('INSERT INTO profiles (code, token) VALUES (?, ?)').run(code, randomBytes(24).toString('hex'));
  return { code, ...newDevice() };
}
const save = (owner, other) => db.prepare('INSERT INTO contacts (owner, code, label) VALUES (?, ?, ?)').run(owner.code, other.code, 'Friend');
function friends() {
  const pair = [person(), person()];
  save(pair[0], pair[1]);
  save(pair[1], pair[0]);
  return pair;
}
function connect(who, identity = who) {
  const socket = new FakeSocket();
  socket.tag = who.code;
  socket.serializeAttachment({ profile: who.code });
  sockets.push(socket);
  tell(socket, 'hello', { device: identity.device, key: identity.key });
  return socket;
}
const tell = (socket, type, frame = {}) => service.receive(socket, JSON.stringify({ type, ...frame }));
const message = (to, extra) => ({ id: randomUUID(), to: to.code, device: to.device, body: '1.aXY.c2VjcmV0', ...extra });
const stored = () => db.prepare('SELECT count(*) AS n FROM messages').get().n;
const receiptCount = () => db.prepare('SELECT count(*) AS n FROM receipts').get().n;
const only = list => { assert.equal(list.length, 1); return list[0]; };
// Both have opened chat once; returns Ana's open socket, with Ben offline.
function benOffline(ana, ben) {
  connect(ben).close();
  const socket = connect(ana);
  socket.take();
  return socket;
}

test('delivers to a connected contact, then reports delivered and read', () => {
  const [ana, ben] = friends();
  const benSocket = connect(ben);
  const anaSocket = connect(ana);
  benSocket.take();
  anaSocket.take();
  const sent = message(ben);
  tell(anaSocket, 'send', sent);
  assert.deepEqual(only(anaSocket.take()), { type: 'sent', id: sent.id, to: ben.code, device: ben.device, at: Date.now() });
  assert.deepEqual(only(benSocket.take()), { type: 'message', id: sent.id, from: ana.code, device: ana.device, key: ana.key, body: sent.body, at: Date.now() });

  tell(benSocket, 'received', { messages: [{ from: ana.code, id: sent.id }] });
  assert.equal(stored(), 0, 'the server deletes its copy');
  const delivered = only(only(anaSocket.take('receipts')).receipts);
  assert.deepEqual(delivered, { id: sent.id, to: ben.code, device: ben.device, state: 'delivered', at: Date.now() });

  tell(benSocket, 'read', { messages: [{ from: ana.code, id: sent.id }] });
  assert.equal(only(benSocket.take()).type, 'read-saved');
  const read = only(only(anaSocket.take('receipts')).receipts);
  assert.equal(read.state, 'read');
  tell(anaSocket, 'receipts-saved', { receipts: [delivered] });
  assert.equal(receiptCount(), 1, 'confirming "delivered" must not lose "read"');
  tell(anaSocket, 'receipts-saved', { receipts: [read] });
  assert.equal(receiptCount(), 0);
});

test('keeps messages for an offline contact, in order, until they are confirmed', () => {
  const [ana, ben] = friends();
  const anaSocket = benOffline(ana, ben);
  const sent = [message(ben), message(ben), message(ben)];
  for (const item of sent) tell(anaSocket, 'send', item);
  anaSocket.close();
  const ids = socket => socket.take('message').map(({ id }) => id);

  const first = connect(ben);
  assert.deepEqual(ids(first), sent.map(({ id }) => id));
  first.close();
  const second = connect(ben);
  assert.deepEqual(ids(second), sent.map(({ id }) => id), 'a crash before confirming loses nothing');
  tell(second, 'received', { messages: sent.map(({ id }) => ({ from: ana.code, id })) });
  second.close();
  assert.deepEqual(ids(connect(ben)), []);

  const receipts = connect(ana).take('receipts').flatMap(frame => frame.receipts);
  assert.deepEqual(receipts.map(({ id, state }) => [id, state]), sent.map(({ id }) => [id, 'delivered']), 'the sender learns of it later');
});

test('a retry never creates a duplicate, before or after delivery', () => {
  const [ana, ben] = friends();
  const anaSocket = benOffline(ana, ben);
  const sent = message(ben);
  tell(anaSocket, 'send', sent);
  const { at } = only(anaSocket.take('sent'));
  mock.timers.tick(5000);
  tell(anaSocket, 'send', sent);
  assert.equal(only(anaSocket.take('sent')).at, at, 'confirmed with the original time');
  assert.equal(stored(), 1);

  const benSocket = connect(ben);
  assert.equal(benSocket.take('message').length, 1);
  tell(benSocket, 'received', { messages: [{ from: ana.code, id: sent.id }] });
  tell(anaSocket, 'send', sent);
  assert.equal(only(anaSocket.take('sent')).at, at);
  assert.equal(benSocket.take('message').length, 0);
  assert.equal(stored(), 0);
});

test('a message ID used by one sender does not affect another', () => {
  const [ana, ben] = friends();
  const eve = person();
  save(eve, ben);
  save(ben, eve);
  const anaSocket = benOffline(ana, ben);
  const eveSocket = connect(eve);
  const sent = message(ben);
  tell(eveSocket, 'send', sent);
  tell(anaSocket, 'send', sent);
  assert.deepEqual(connect(ben).take('message').map(({ from }) => from), [eve.code, ana.code]);
});

test('deletes undelivered messages after 30 days and tells the sender', async () => {
  const [ana, ben] = friends();
  const anaSocket = benOffline(ana, ben);
  const sent = message(ben);
  tell(anaSocket, 'send', sent);
  await Promise.all(waits);
  assert.equal(alarm, Date.now() + 30 * day);
  anaSocket.close();

  mock.timers.tick(30 * day - 1);
  await service.cleanUp();
  assert.equal(stored(), 1);
  mock.timers.tick(1);
  assert.equal(connect(ben).take('message').length, 0, 'not delivered late, even before cleaning up');
  alarm = null;
  await service.cleanUp();
  assert.equal(stored(), 0);

  const again = connect(ana);
  const receipt = only(only(again.take('receipts')).receipts);
  assert.deepEqual([receipt.id, receipt.state], [sent.id, 'expired']);
  tell(again, 'send', sent);
  assert.equal(only(again.take()).type, 'sent', 'an expired message can be sent again');
  assert.equal(stored(), 1);
});

test('cleaning up is rescheduled sooner when only old receipts were waiting', async () => {
  const [ana, ben] = friends();
  const anaSocket = benOffline(ana, ben);
  alarm = Date.now() + 90 * day;
  tell(anaSocket, 'send', message(ben));
  await Promise.all(waits);
  assert.equal(alarm, Date.now() + 30 * day);
});

test('only people who saved each other can message or see keys', () => {
  const ana = person();
  const ben = person();
  const anaSocket = benOffline(ana, ben);
  const attempt = () => {
    const sent = message(ben);
    tell(anaSocket, 'send', sent);
    tell(anaSocket, 'keys', { profile: ben.code });
    const [send, keys] = anaSocket.take();
    assert.deepEqual([send.type, send.id, keys.type, send.code], ['error', sent.id, 'error', keys.code]);
    return send.code;
  };
  assert.equal(attempt(), 'not-contact');
  save(ana, ben);
  assert.equal(attempt(), 'not-mutual');
  db.prepare('DELETE FROM contacts').run();
  save(ben, ana);
  assert.equal(attempt(), 'not-contact');
  assert.equal(stored(), 0);
  save(ana, ben);
  tell(anaSocket, 'keys', { profile: ben.code });
  assert.deepEqual(only(anaSocket.take()).devices, [{ id: ben.device, key: ben.key }]);
});

test('a stranger cannot leave read receipts or confirm messages for someone else', () => {
  const [ana, ben] = friends();
  const eve = person();
  const anaSocket = benOffline(ana, ben);
  const sent = message(ben);
  tell(anaSocket, 'send', sent);
  anaSocket.take();
  const eveSocket = connect(eve);
  tell(eveSocket, 'received', { messages: [{ from: ana.code, id: sent.id }] });
  tell(eveSocket, 'read', { messages: [{ from: ana.code, id: sent.id }] });
  assert.equal(stored(), 1);
  assert.equal(receiptCount(), 0);
  assert.deepEqual(anaSocket.take(), []);
});

test('a replaced device hands its waiting messages back to the sender', () => {
  const [ana, ben] = friends();
  const oldSocket = connect(ben);
  oldSocket.close();
  const anaSocket = connect(ana);
  const sent = message(ben);
  tell(anaSocket, 'send', sent);
  anaSocket.take();

  const fresh = newDevice();
  const benSocket = connect(ben, fresh);
  assert.equal(benSocket.take('message').length, 0);
  const [receipts, keys] = anaSocket.take();
  assert.deepEqual([receipts.receipts[0].id, receipts.receipts[0].state], [sent.id, 'resend']);
  assert.deepEqual(keys, { type: 'keys', profile: ben.code, devices: [{ id: fresh.device, key: fresh.key }] });

  tell(anaSocket, 'send', sent);
  const refused = only(anaSocket.take());
  assert.deepEqual([refused.code, refused.devices], ['device-changed', keys.devices]);
  tell(anaSocket, 'send', { ...sent, device: fresh.device });
  assert.equal(only(benSocket.take('message')).id, sent.id);
});

test('a contact who never opened chat has no devices', () => {
  const [ana, ben] = friends();
  const anaSocket = connect(ana);
  anaSocket.take();
  tell(anaSocket, 'send', message(ben));
  const refused = only(anaSocket.take());
  assert.deepEqual([refused.code, refused.devices], ['device-changed', []]);
});

test('one device keeps one socket and one key', () => {
  const [ana] = friends();
  const first = connect(ana);
  const second = connect(ana);
  assert.equal(first.closed, 4001);
  assert.equal(second.readyState, 1);
  const other = connect(ana, { device: ana.device, key: newKey() });
  assert.equal(only(other.take()).code, 'device-key');
  assert.equal(second.readyState, 1);
});

test('limits messages per minute', () => {
  const [ana, ben] = friends();
  const anaSocket = benOffline(ana, ben);
  mock.timers.tick(1000);
  for (let i = 0; i < limits.perMinute; i++) tell(anaSocket, 'send', message(ben));
  assert.equal(anaSocket.take('sent').length, 60);
  mock.timers.tick(10_000);
  const blocked = message(ben);
  tell(anaSocket, 'send', blocked);
  const refused = only(anaSocket.take());
  assert.deepEqual([refused.code, refused.retry], ['rate', 50_000]);
  mock.timers.tick(refused.retry);
  tell(anaSocket, 'send', blocked);
  assert.equal(only(anaSocket.take()).type, 'sent');
});

test('limits waiting messages and sends a backlog in steps without gaps', () => {
  const [ana, ben] = friends();
  const anaSocket = benOffline(ana, ben);
  const ids = [];
  for (let i = 0; i < limits.waiting; i++) {
    if (i % 60 === 0) mock.timers.tick(60_000);
    const item = message(ben);
    ids.push(item.id);
    tell(anaSocket, 'send', item);
  }
  assert.equal(anaSocket.take('sent').length, 1000);
  mock.timers.tick(60_000);
  tell(anaSocket, 'send', message(ben));
  assert.equal(only(anaSocket.take()).code, 'full');

  const benSocket = connect(ben);
  const got = [];
  for (let batch = benSocket.take('message'); batch.length; batch = benSocket.take('message')) {
    assert.ok(batch.length <= limits.window);
    got.push(...batch.map(({ id }) => id));
    tell(benSocket, 'received', { messages: batch.map(({ from, id }) => ({ from, id })) });
  }
  assert.deepEqual(got, ids);
  const late = message(ben);
  tell(anaSocket, 'send', late);
  assert.equal(only(benSocket.take('message')).id, late.id, 'a new message still arrives after the queue was emptied');
});

test('state survives the server restarting under open sockets', () => {
  const [ana, ben] = friends();
  const benSocket = connect(ben);
  const anaSocket = connect(ana);
  tell(anaSocket, 'send', message(ben));
  benSocket.take();
  startService();
  const sent = message(ben);
  tell(anaSocket, 'send', sent);
  assert.equal(only(benSocket.take('message')).id, sent.id, 'nothing is sent twice');
});

test('refuses malformed and oversized frames', () => {
  const [ana, ben] = friends();
  const anaSocket = benOffline(ana, ben);
  const bad = [
    'nonsense', 'null', '[]', '{"type":"constructor"}', '{"type":"hello"}', '{"type":"send"}', '{"type":"read","messages":[null]}',
    '{"type":"received","messages":{}}', '{"type":"receipts-saved","receipts":[{}]}', '{"type":"keys","profile":7}',
    JSON.stringify({ type: 'send', ...message(ben, { body: 'Hello, readable text' }) }),
  ];
  for (const text of bad) {
    service.receive(anaSocket, text);
    assert.equal(only(anaSocket.take()).code, 'invalid', text);
  }
  tell(anaSocket, 'send', message(ben, { body: '1.' + 'a'.repeat(limits.body) }));
  assert.equal(only(anaSocket.take()).code, 'too-long');
  assert.equal(stored(), 0);
  service.receive(anaSocket, 'x'.repeat(limits.frame + 1));
  assert.equal(anaSocket.closed, 1009);

  const silent = new FakeSocket();
  silent.serializeAttachment({ profile: ana.code });
  tell(silent, 'send', message(ben));
  assert.equal(only(silent.take()).code, 'invalid', 'hello must come first');
});

test('the longest message fits once encrypted', () => {
  // 4,000 characters at 3 bytes each, plus details such as the reply it quotes.
  const longest = Buffer.byteLength(JSON.stringify({ text: '語'.repeat(4000), reply: randomUUID() })) + 1000;
  assert.ok(Math.ceil(longest * 4 / 3) < limits.body);
});

test('opening the app renews the contact cookie', async () => {
  const { code } = person();
  const { token } = db.prepare('SELECT token FROM profiles WHERE code = ?').get(code);
  const list = cookie => contacts.fetch(new Request('https://chat.test/api/contacts', { headers: { Cookie: '__Host-chatlingua=' + cookie } }));
  const response = await list(token);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Set-Cookie'), new RegExp('^__Host-chatlingua=' + token + '; .*HttpOnly.*Max-Age=31536000$'));
  const refused = await list('wrong');
  assert.equal(refused.status, 401);
  assert.equal(refused.headers.get('Set-Cookie'), null);
});

test('adding a one-way contact sends neither person any keys', () => {
  const [ana, ben] = [person(), person()];
  const a = connect(ana), b = connect(ben);
  a.take(); b.take();
  save(ana, ben);
  service.contactAdded(ana.code, ben.code);
  assert.deepEqual([a.take(), b.take()], [[], []]);
});

test('an open app hears when a call starts and stops ringing', async () => {
  db.exec('CREATE TABLE rooms (id TEXT PRIMARY KEY, expires INTEGER, state TEXT)');
  const [ana, ben] = friends();
  const stranger = connect(person());
  const [anaSocket, benSocket] = [connect(ana), connect(ben)];
  const all = [anaSocket, benSocket, stranger];
  const post = (who, path, body) => {
    const { token } = db.prepare('SELECT token FROM profiles WHERE code = ?').get(who.code);
    return contacts.fetch(new Request('https://test/api/contacts' + path, {
      method: 'POST', headers: { Cookie: '__Host-chatlingua=' + token }, body: JSON.stringify(body),
    }));
  };
  const ring = async () => {
    const room = randomBytes(18).toString('hex');
    const state = JSON.stringify({ host: { token: 'host' }, guest: null });
    rooms.clear();
    db.exec('DELETE FROM rooms');
    rooms.set(room, { expires: Date.now() + day, state });
    db.prepare('INSERT INTO rooms VALUES (?, ?, ?)').run(room, Date.now() + day, state);
    assert.equal((await post(ana, '/ring', { code: ben.code, room, hostToken: 'host' })).status, 201);
    return room;
  };
  const heard = () => all.map(socket => socket.take('calls'));
  const calls = [{ type: 'calls' }];
  heard();

  const declined = await ring();
  assert.deepEqual(heard(), [[], calls, []], 'only the person being called, without any details');
  await post(ben, '/decline', { room: declined });
  assert.deepEqual(heard(), [calls, calls, []], 'a decline also reaches the caller');
  const missed = await ring();
  heard();
  contacts.cancelRing(missed);
  assert.deepEqual(heard(), [[], calls, []], 'the caller hung up');
  const answered = await ring();
  heard();
  await post(ben, '/accept', { room: answered });
  assert.deepEqual(heard(), [[], calls, []], 'other tabs stop ringing after an answer');
});

test('a message makes a notification unless the app is on screen', () => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2027, 0, 1) });
  const [ana, ben] = friends();
  const pushed = [];
  contacts.pushMessage = (...details) => pushed.push(details);
  const anaSocket = benOffline(ana, ben);
  const send = extra => { const sent = message(ben, extra); tell(anaSocket, 'send', sent); return sent; };
  const taken = () => pushed.splice(0);

  const offline = send();
  assert.deepEqual(taken(), [[ben.code, ana.code, offline.id]], 'the app is closed');
  tell(anaSocket, 'send', offline);
  assert.deepEqual(taken(), [], 'a repeat does not notify again');
  send({ quiet: true });
  assert.deepEqual(taken(), [], 'edits and deletes');

  const benSocket = connect(ben);
  const confirm = ({ id }) => tell(benSocket, 'received', { messages: [{ from: ana.code, id }] });
  confirm(send());
  assert.equal(taken().length, 1, 'connected, but it never said it is on screen');
  tell(benSocket, 'visible', { visible: true });
  confirm(send());
  mock.timers.tick(60_000);
  assert.deepEqual(taken(), [], 'on screen');
  mock.timers.tick(11_000);
  confirm(send());
  assert.equal(taken().length, 1, 'silent for over 70 seconds');
  benSocket.answered = Date.now();
  confirm(send());
  mock.timers.tick(20_000);
  assert.deepEqual(taken(), [], 'it answered again');
  const lost = send();
  assert.deepEqual(taken(), []);
  mock.timers.tick(10_000);
  assert.deepEqual(taken(), [[ben.code, ana.code, lost.id]], 'on screen, but the message was never confirmed');
  confirm(lost);
  tell(benSocket, 'visible', { visible: false });
  confirm(send());
  assert.equal(taken().length, 1, 'hidden');
  tell(benSocket, 'visible', { visible: 'yes' });
  assert.equal(benSocket.take('error').length, 1);
});

test('message notifications only go to devices that asked, and say nothing but who it is from', async t => {
  const rsa = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign']);
  const pem = Buffer.from(await crypto.subtle.exportKey('pkcs8', rsa.privateKey)).toString('base64');
  const ec = async () => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    return { d: (await crypto.subtle.exportKey('jwk', pair.privateKey)).d, key: Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url') };
  };
  const vapid = await ec();
  env = { VAPID_PUBLIC_KEY: vapid.key, VAPID_PRIVATE_KEY: vapid.d, FCM_SERVICE_ACCOUNT: JSON.stringify({
    project_id: 'test', client_email: 'test@example.com', private_key: '-----BEGIN PRIVATE KEY-----' + pem + '-----END PRIVATE KEY-----' }) };
  startService();
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, { headers, body }) => {
    if (String(url).includes('oauth2')) return Response.json({ access_token: 'token', expires_in: 3600 });
    requests.push({ url: String(url), ttl: headers.TTL, message: String(url).includes('fcm') && JSON.parse(body).message });
    return new Response('');
  });
  const [ana, ben] = friends();
  const { token } = db.prepare('SELECT token FROM profiles WHERE code = ?').get(ben.code);
  const post = async (path, body) => assert.equal((await contacts.fetch(new Request('https://test/api/contacts' + path, {
    method: 'POST', headers: { Cookie: '__Host-chatlingua=' + token }, body: JSON.stringify(body),
  }))).status, 201);
  const [oldPhone, phone] = ['o'.repeat(120), 'p'.repeat(120)];
  const keys = { p256dh: (await ec()).key, auth: randomBytes(16).toString('base64url') };
  await post('/fcm-register', { token: oldPhone });
  await post('/fcm-register', { token: phone, messages: true });
  await post('/push-subscribe', { endpoint: 'https://push.googleapis.com/old', keys });
  await post('/push-subscribe', { endpoint: 'https://push.googleapis.com/new', keys, messages: true });

  const sent = message(ben);
  tell(benOffline(ana, ben), 'send', sent);
  await Promise.all(waits);
  assert.equal(requests.length, 2);
  const firebase = only(requests.filter(({ message }) => message)).message;
  assert.equal(firebase.token, phone);
  assert.deepEqual(firebase.data, { type: 'message', sender: ana.code, name: 'Friend', id: sent.id });
  assert.ok(!Object.keys(firebase.data).some(key => /^(from|message_type|google|gcm)/.test(key)), 'Firebase refuses these names');
  assert.deepEqual(firebase.android, { priority: 'HIGH', ttl: '2419200s' });
  const web = only(requests.filter(({ message }) => !message));
  assert.deepEqual([web.url, web.ttl], ['https://push.googleapis.com/new', '2419200']);

  requests.length = 0;
  await post('/fcm-register', { token: phone });
  contacts.push(ben.code, { type: 'ring' }, { ttl: 45 });
  await Promise.all(waits);
  assert.equal(requests.length, 4, 'calls still reach every device');
  assert.ok(requests.every(({ ttl, message }) => message ? message.android.ttl === '45s' : ttl === '45'));
  assert.equal(db.prepare('SELECT sum(messages) AS n FROM fcm_tokens').get().n, 0, 'turning chat off stops them');
});
