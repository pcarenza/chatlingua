// Encryption for saved chats, using the browser's own cryptography only.
//
// Each device has a P-256 key pair. A message body is "1.<salt>.<iv>.<ciphertext>": ECDH gives the two devices a
// shared secret, HKDF turns it and a random salt into a key used for this message alone, and AES-GCM encrypts.
// Who sent it, who it is for and its ID are authenticated too, so a message can't be altered, sent back or moved to
// another chat. The leading number is the format version, so stronger encryption can be added later.

const version = '1';
const encoder = new TextEncoder();
const curve = { name: 'ECDH', namedCurve: 'P-256' };

const encode = bytes => {
  let text = '';
  for (const byte of new Uint8Array(bytes)) text += String.fromCharCode(byte);
  return btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
};
const decode = text => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));

// The private key can be used here but never read out. Browsers can store it in IndexedDB as it is.
export async function createIdentity() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey(curve, false, ['deriveBits']);
  return { device: crypto.randomUUID(), key: encode(await crypto.subtle.exportKey('raw', publicKey)), privateKey };
}

async function messageKey(privateKey, peerKey, salt, context) {
  const peer = await crypto.subtle.importKey('raw', decode(peerKey), curve, false, []);
  const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, privateKey, 256);
  const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: context }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

// from and to are { profile, device, key }.
const contextOf = (id, from, to) => encoder.encode(JSON.stringify(['chatlingua-message', version, id,
  from.profile, from.device, from.key, to.profile, to.device, to.key]));

export async function encryptMessage(payload, { id, from, to, privateKey }) {
  const context = contextOf(id, from, to);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await messageKey(privateKey, to.key, salt, context);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: context }, key, encoder.encode(JSON.stringify(payload)));
  return [version, encode(salt), encode(iv), encode(data)].join('.');
}

// Throws if the message was altered, was meant for someone else or uses a newer format.
export async function decryptMessage(body, { id, from, to, privateKey }) {
  const parts = body.split('.');
  if (parts.length !== 4 || parts[0] !== version) throw new Error('Unknown message format');
  const [salt, iv, data] = parts.slice(1).map(decode);
  const context = contextOf(id, from, to);
  const key = await messageKey(privateKey, from.key, salt, context);
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: context }, key, data)));
}

// Files are split into parts of up to 1,000,000 bytes. Each file has a key of its own, so a part's IV can simply be its number.
// The ID and the number of parts are authenticated, so parts can't be swapped, dropped or moved to another file.
export const filePart = 1_000_000;
export const newFileKey = () => encode(crypto.getRandomValues(new Uint8Array(32)));

async function partCipher(key, { id, part, parts }) {
  const iv = new Uint8Array(12);
  new DataView(iv.buffer).setUint32(8, part);
  const secret = await crypto.subtle.importKey('raw', decode(key), 'AES-GCM', false, ['encrypt', 'decrypt']);
  return [secret, { name: 'AES-GCM', iv, additionalData: encoder.encode(JSON.stringify(['chatlingua-file', 1, id, part, parts])) }];
}

// The result is 16 bytes longer than the part.
export async function encryptPart(bytes, details) {
  const [secret, algorithm] = await partCipher(details.key, details);
  return new Uint8Array(await crypto.subtle.encrypt(algorithm, secret, bytes));
}

// Throws if the part was altered or doesn't belong here.
export async function decryptPart(bytes, details) {
  const [secret, algorithm] = await partCipher(details.key, details);
  return new Uint8Array(await crypto.subtle.decrypt(algorithm, secret, bytes));
}

// Both people see the same 40 digits only if each has the other's real key. Each person's key fills its own half, so
// a fake key has to match on its own rather than as one of many pairs.
export async function safetyCode(a, b) {
  const halves = await Promise.all([a, b].map(async ({ profile, key }) => {
    const hash = new DataView(await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(['chatlingua-safety', profile, key]))));
    return [0, 8, 16, 24].map(offset => String(hash.getBigUint64(offset) % 100_000n).padStart(5, '0')).join(' ');
  }));
  return halves.sort().join(' ');
}
