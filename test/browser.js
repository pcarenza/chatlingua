// Drives an installed Chrome or Edge without a window, through its debugging protocol.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const browserPath = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));

export async function launch() {
  const folder = await mkdtemp(join(tmpdir(), 'chatlingua-test-'));
  const child = spawn(browserPath, ['--headless=new', '--remote-debugging-port=0', '--no-first-run',
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--user-data-dir=' + folder, 'about:blank'],
    { stdio: ['ignore', 'ignore', 'pipe'] });
  const exited = new Promise(resolve => child.once('exit', resolve));
  const address = await new Promise((resolve, reject) => {
    let output = '';
    child.stderr.on('data', data => {
      output += data;
      const match = /DevTools listening on (ws:\S+)/.exec(output);
      if (match) resolve(match[1]);
    });
    exited.then(() => reject(new Error('The browser did not start')));
  });
  const socket = new WebSocket(address);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const waiting = new Map();
  const loads = new Map();
  const workers = new Map();
  let next = 0;
  socket.onmessage = ({ data }) => {
    const { id, result, error, method, params, sessionId } = JSON.parse(data);
    if (method === 'Page.loadEventFired') loads.get(sessionId)?.();
    if (method === 'ServiceWorker.workerRegistrationUpdated') for (const { scopeURL, registrationId } of params.registrations) {
      if (scopeURL.startsWith('http')) workers.set(sessionId, registrationId);
    }
    if (!waiting.has(id)) return;
    const { resolve, reject } = waiting.get(id);
    waiting.delete(id);
    if (error) reject(new Error(error.message)); else resolve(result);
  };
  const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    waiting.set(++next, { resolve, reject });
    socket.send(JSON.stringify({ id: next, method, params, sessionId }));
  });

  const contexts = [];
  return {
    // A separate profile, like another person's browser. Returns a function that opens tabs in it.
    async person() {
      const { browserContextId } = await call('Target.createBrowserContext');
      contexts.push(browserContextId);
      return async (url, { viewport, init } = {}) => {
        const { targetId } = await call('Target.createTarget', { url: 'about:blank', browserContextId });
        const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
        await call('Page.enable', {}, sessionId);
        if (viewport) await call('Emulation.setDeviceMetricsOverride', { ...viewport, mobile: true, deviceScaleFactor: 1 }, sessionId);
        if (init) await call('Page.addScriptToEvaluateOnNewDocument', { source: '(' + init + ')()' }, sessionId);
        const loaded = new Promise(resolve => loads.set(sessionId, resolve));
        await call('Page.navigate', { url }, sessionId);
        await loaded;
        return {
          // Runs a function in the page and returns its result.
          async run(work, ...values) {
            const { result, exceptionDetails } = await call('Runtime.evaluate', {
              expression: '(' + work + ')(...' + JSON.stringify(values) + ')', awaitPromise: true, returnByValue: true,
            }, sessionId);
            if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
            return result.value;
          },
          close: () => call('Target.closeTarget', { targetId }),
          // Presses and releases a key, like the keyboard would. Escape is 27.
          async press(key, keyCode) {
            for (const type of ['keyDown', 'keyUp']) await call('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: keyCode }, sessionId);
          },
          // Hands the page's service worker a push message, like the browser's push service would.
          async push(message) {
            await call('ServiceWorker.enable', {}, sessionId);
            for (let i = 0; i < 50 && !workers.get(sessionId); i++) await new Promise(resolve => setTimeout(resolve, 100));
            await call('ServiceWorker.deliverPushMessage', { origin: new URL(url).origin, registrationId: workers.get(sessionId), data: JSON.stringify(message) }, sessionId);
          },
          allowNotifications: () => call('Browser.grantPermissions', { origin: new URL(url).origin, permissions: ['notifications'], browserContextId }),
        };
      };
    },
    // Closes everyone's tabs. Left open, each one slows the next test down.
    async clear() {
      for (const browserContextId of contexts.splice(0)) await call('Target.disposeBrowserContext', { browserContextId });
    },
    async close() {
      await call('Browser.close').catch(() => {});
      await exited;
      await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
    },
  };
}
