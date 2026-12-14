import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { speechRestart } from '../android-bridge.js';

// Runs the real restart rule from app.js on one microphone level every 5 seconds, starting just after recognized text.
// Returns the seconds at which the recognizer was restarted.
async function restarts(levels, { listenedFor = 0, speaking = [] } = {}) {
  const source = await readFile(new URL('../app.js', import.meta.url), 'utf8');
  const code = source.slice(source.indexOf('const sessionExpiring'), source.indexOf('function speechUnavailable'));
  let now = 1_000_000;
  let index = 0;
  const times = [];
  const rule = new Function('Date', 'diag', 'voiceIsSpeaking', 'speechRestart', code + '; return restartIfStalled;')(
    { now: () => now }, () => {}, () => speaking.includes(index), speechRestart);
  const current = { listening: true, listenStarted: now - listenedFor, lastHeard: now, recognition: { abort: () => times.push((index + 1) * 5) } };
  for (; index < levels.length; index++) {
    now += 5000;
    rule(current, levels[index]);
  }
  return times;
}

test('a silent recognizer restarts in a room that is never quiet for long', async () => {
  // Levels from a real call where captions stayed stuck until they were turned off and on.
  const levels = [0.107, 0.008, 0.131, 0.035, 0.035, 0.189, 0.172, 0.056, 0.007, 0.215, 0.037];
  assert.deepEqual(await restarts(levels, { speaking: [1, 4, 8] }), [45]);
});

test('a silent recognizer restarts at the first pause after 30 seconds', async () => {
  assert.deepEqual(await restarts([0.2, 0.2, 0.01, 0.2, 0.2, 0.2, 0.01, 0.01]), [35]);
});

test('constant noise without any text restarts after 45 seconds', async () => {
  assert.deepEqual(await restarts(Array(10).fill(0.2)), [45]);
});

test('silence, and the sound of the app’s own voice, never restart the recognizer', async () => {
  assert.deepEqual(await restarts(Array(30).fill(0.01)), []);
  assert.deepEqual(await restarts(Array(30).fill(0.2), { speaking: [...Array(30).keys()] }), []);
});

test('a session near Android’s limit is renewed after 10 seconds of quiet', async () => {
  assert.deepEqual(await restarts([0.01, 0.01], { listenedFor: 200_000 }), [10]);
});
