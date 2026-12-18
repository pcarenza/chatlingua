// Photo checks that need no server or browser.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { photoLabel, photoMaxBytes, preparePhoto, validPhoto } from '../photos.js';

const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46);
const gif = Uint8Array.from(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));

test('only real JPEG and GIF bytes are valid photos', () => {
  assert.equal(validPhoto(jpeg, 'image/jpeg'), true);
  assert.equal(validPhoto(gif, 'image/gif'), true);
  assert.equal(validPhoto(Uint8Array.from(Buffer.from('GIF87a....')), 'image/gif'), true);
  assert.equal(validPhoto(gif, 'image/jpeg'), false, 'a GIF is not a JPEG');
  assert.equal(validPhoto(jpeg, 'image/gif'), false, 'a JPEG is not a GIF');
  assert.equal(validPhoto(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0), 'image/jpeg'), false, 'a PNG is neither');
  assert.equal(validPhoto(Uint8Array.of(0xff, 0xd8), 'image/jpeg'), false, 'too short');
  assert.equal(validPhoto(jpeg, 'image/png'), false);
  assert.equal(validPhoto(undefined, 'image/jpeg'), false);
  assert.equal(validPhoto(new Uint8Array(photoMaxBytes + 1).fill(0xff), 'image/jpeg'), false, 'over 10 MB');
});

test('a GIF is prepared unchanged, up to 10 MB', async () => {
  const prepared = await preparePhoto(new File([gif], 'wave.gif', { type: 'application/octet-stream' }));
  assert.equal(prepared.mime, 'image/gif');
  assert.equal(prepared.blob.type, 'image/gif');
  assert.deepEqual(new Uint8Array(await prepared.blob.arrayBuffer()), gif);

  const big = new Uint8Array(photoMaxBytes + 1);
  big.set(Buffer.from('GIF89a'));
  await assert.rejects(preparePhoto(new File([big], 'big.gif')), { message: 'GIFs can be up to 10 MB.' });
  big.set(Buffer.from('GIF89a'));
  const limit = await preparePhoto(new File([big.subarray(0, photoMaxBytes)], 'limit.gif'));
  assert.equal(limit.blob.size, photoMaxBytes);
});

test('something that is not an image gets the error', async () => {
  await assert.rejects(preparePhoto(new File(['just some text'], 'notes.txt', { type: 'text/plain' })), { message: 'Choose a photo (JPEG, PNG, WebP or GIF).' });
  await assert.rejects(preparePhoto(new File([], 'empty.jpg', { type: 'image/jpeg' })), { message: 'Choose a photo (JPEG, PNG, WebP or GIF).' });
});

test('photos and GIFs have their own label', () => {
  assert.equal(photoLabel('image/jpeg'), '🖼️ Photo');
  assert.equal(photoLabel('image/gif'), '🖼️ GIF');
  assert.equal(photoLabel('image/jpeg', text => text.toUpperCase()), '🖼️ PHOTO');
});
