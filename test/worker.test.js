// The same delivery through the real Worker. Start `npm run dev:cloudflare`, then set CHATLINGUA_URL, for example
// http://localhost:8787. It creates throwaway profiles, so don't point it at the live site.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';

const base = process.env.CHATLINGUA_URL;
const local = base && ['localhost', '127.0.0.1'].includes(new URL(base).hostname);
const options = { skip: !local && 'set CHATLINGUA_URL to a local Worker', timeout: 60_000 };

async function api(path, body, cookie = '') {
  const response = await fetch(base + '/api/contacts' + path, {
    method: body ? 'POST' : 'GET', headers: { Cookie: cookie }, body: body && JSON.stringify(body),
  });
  return { response, data: await response.json() };
}

async function person() {
  const { response, data } = await api('/profile', {});
  return {
    code: data.code, cookie: response.headers.get('Set-Cookie').split(';')[0], device: randomUUID(),
    key: Buffer.concat([Buffer.from([4]), randomBytes(64)]).toString('base64url'),
  };
}

function open(headers) {
  const socket = new WebSocket(base.replace(/^http/, 'ws') + '/api/messages/socket', { headers });
  const frames = [];
  const waiting = [];
  socket.onmessage = ({ data }) => {
    const frame = data === 'pong' ? { type: 'pong' } : JSON.parse(data);
    const index = waiting.findIndex(item => item.type === frame.type);
    if (index < 0) frames.push(frame); else waiting.splice(index, 1)[0].resolve(frame);
  };
  return {
    socket,
    opened: new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('refused')); }),
    closed: new Promise(resolve => { socket.onclose = resolve; }),
    tell: (type, frame) => socket.send(JSON.stringify({ type, ...frame })),
    next(type) {
      const index = frames.findIndex(frame => frame.type === type);
      return index < 0 ? new Promise(resolve => waiting.push({ type, resolve })) : Promise.resolve(frames.splice(index, 1)[0]);
    },
  };
}

async function connect(who) {
  const link = open({ Cookie: who.cookie, Origin: new URL(base).origin });
  await link.opened;
  link.tell('hello', { device: who.device, key: who.key });
  await link.next('ready');
  return link;
}

test('refuses sockets without the right cookie and origin', options, async () => {
  const ana = await person();
  const { origin } = new URL(base);
  await assert.rejects(open({ Cookie: ana.cookie, Origin: 'https://elsewhere.example' }).opened);
  await assert.rejects(open({ Cookie: ana.cookie }).opened);
  await assert.rejects(open({ Origin: origin }).opened);
  assert.equal((await fetch(base + '/api/messages/socket', { headers: { Cookie: ana.cookie, Origin: origin } })).status, 426);
});

test('delivers offline and live, and carries on after the server sleeps', options, async () => {
  const [ana, ben] = [await person(), await person()];
  await api('/save', { code: ben.code, label: 'Ben' }, ana.cookie);
  await api('/save', { code: ana.code, label: 'Ana' }, ben.cookie);
  const brief = await connect(ben);
  brief.socket.close();
  assert.ok((await brief.closed).wasClean, 'the server completes the closing handshake');

  const anaLink = await connect(ana);
  const send = async () => {
    const id = randomUUID();
    anaLink.tell('send', { id, to: ben.code, device: ben.device, body: '1.aXY.c2VjcmV0' });
    assert.equal((await anaLink.next('sent')).id, id);
    return id;
  };
  const offline = await send();
  const benLink = await connect(ben);
  const receive = async id => {
    assert.equal((await benLink.next('message')).id, id);
    benLink.tell('received', { messages: [{ from: ana.code, id }] });
    const { receipts } = await anaLink.next('receipts');
    assert.deepEqual([receipts[0].id, receipts[0].state], [id, 'delivered']);
    anaLink.tell('receipts-saved', { receipts });
  };
  await receive(offline);
  benLink.socket.send('ping');
  await benLink.next('pong');

  // Idle sockets let the Durable Object leave memory after about 10 seconds, unless an open app keeps it busy.
  await sleep(15_000);
  await receive(await send());

  const replacement = await connect(ben);
  assert.equal((await benLink.closed).code, 4001);
  replacement.socket.close();
  anaLink.socket.close();
  await Promise.all([replacement.closed, anaLink.closed]);
});
