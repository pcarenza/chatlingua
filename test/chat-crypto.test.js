import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createIdentity, decryptMessage, decryptPart, encryptMessage, encryptPart, newFileKey, safetyCode } from '../chat-crypto.js';
import { limits } from '../messages.js';

const person = async profile => ({ profile, ...await createIdentity() });
const ana = await person('aaaaaaaaaaaa');
const ben = await person('bbbbbbbbbbbb');
const eve = await person('eeeeeeeeeeee');
const id = randomUUID();
const payload = { type: 'text', text: '¿Cómo estás? 😀', locale: 'es-ES', at: 1 };
const body = await encryptMessage(payload, { id, from: ana, to: ben, privateKey: ana.privateKey });
const read = (text, change) => decryptMessage(text, { id, from: ana, to: ben, privateKey: ben.privateKey, ...change });

test('the recipient can read a message, and every copy looks different', async () => {
  assert.deepEqual(await read(body), payload);
  const again = await encryptMessage(payload, { id, from: ana, to: ben, privateKey: ana.privateKey });
  assert.notEqual(again, body);
  assert.deepEqual(await read(again), payload);
});

test('a change to any part is rejected', async () => {
  for (const part of [0, 1, 2, 3]) {
    const parts = body.split('.');
    parts[part] = (parts[part][0] === 'A' ? 'B' : part ? 'A' : '2') + parts[part].slice(1);
    await assert.rejects(read(parts.join('.')), undefined, 'part ' + part);
  }
  await assert.rejects(read(body.slice(0, -4)));
  await assert.rejects(read(body + '.AAAA'));
});

test('a message cannot be moved, sent back or claimed by someone else', async () => {
  await assert.rejects(read(body, { id: randomUUID() }));
  await assert.rejects(read(body, { from: { ...ana, profile: eve.profile } }));
  await assert.rejects(read(body, { from: { ...ana, device: randomUUID() } }));
  await assert.rejects(read(body, { from: eve }));
  await assert.rejects(read(body, { from: ben, to: ana, privateKey: ana.privateKey }), undefined, 'sent back to its author');
  await assert.rejects(read(body, { privateKey: eve.privateKey }));
  await assert.rejects(read(body, { to: eve, privateKey: eve.privateKey }));
});

test('the private key cannot be copied out', async () => {
  assert.equal(ana.privateKey.extractable, false);
  for (const format of ['jwk', 'pkcs8']) await assert.rejects(crypto.subtle.exportKey(format, ana.privateKey));
});

test('both people see the same safety code, and it changes with either key', async () => {
  const code = await safetyCode(ana, ben);
  assert.match(code, /^(\d{5} ){7}\d{5}$/);
  assert.equal(await safetyCode(ben, ana), code);
  assert.notEqual(await safetyCode(ana, { ...ben, key: eve.key }), code);
});

test('the longest message fits the server limit', async () => {
  for (const text of ['語'.repeat(4000), '"\n'.repeat(2000)]) {
    const long = await encryptMessage({ ...payload, text, replyTo: id }, { id, from: ana, to: ben, privateKey: ana.privateKey });
    assert.ok(long.length < limits.body);
  }
});

test('a file part is read back, 16 bytes longer, and only where it belongs', async () => {
  const key = newFileKey();
  assert.match(key, /^[A-Za-z0-9_-]{43}$/);
  const where = { key, id, part: 2, parts: 4 };
  const bytes = crypto.getRandomValues(new Uint8Array(1000));
  const sealed = await encryptPart(bytes, where);
  assert.equal(sealed.length, 1016);
  assert.deepEqual(await decryptPart(sealed, where), bytes);
  for (const change of [{ key: newFileKey() }, { id: randomUUID() }, { part: 1 }, { part: 3 }, { parts: 5 }]) {
    await assert.rejects(decryptPart(sealed, { ...where, ...change }), undefined, JSON.stringify(change));
  }
  const altered = Uint8Array.from(sealed);
  altered[500] ^= 1;
  await assert.rejects(decryptPart(altered, where));
  await assert.rejects(decryptPart(sealed.subarray(0, 1000), where));
  assert.notDeepEqual(Array.from(sealed), Array.from(await encryptPart(new Uint8Array(1000), where)));
});
