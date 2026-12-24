import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
const files = [
  ['/', 'index.html', 'text/html'],
  ['/style.css', 'style.css', 'text/css'],
  ['/app.js', 'app.js', 'text/javascript'],
  ['/i18n.js', 'i18n.js', 'text/javascript'],
  ['/android-bridge.js', 'android-bridge.js', 'text/javascript'],
  ['/face-effects.js', 'face-effects.js', 'text/javascript'],
  ['/video-filters.js', 'video-filters.js', 'text/javascript'],
  ['/ringer.js', 'ringer.js', 'text/javascript'],
  ['/chat-crypto.js', 'chat-crypto.js', 'text/javascript'],
  ['/chat-database.js', 'chat-database.js', 'text/javascript'],
  ['/chat-store.js', 'chat-store.js', 'text/javascript'],
  ['/chat-files.js', 'chat-files.js', 'text/javascript'],
  ['/chat-sync.js', 'chat-sync.js', 'text/javascript'],
  ['/conversations.js', 'conversations.js', 'text/javascript'],
  ['/stickers.js', 'stickers.js', 'text/javascript'],
  ['/media.js', 'media.js', 'text/javascript'],
  ['/photos.js', 'photos.js', 'text/javascript'],
  ['/reactions.js', 'reactions.js', 'text/javascript'],
  ['/gpu-probe.js', 'gpu-probe.js', 'text/javascript'],
  ['/companion.js', 'companion.js', 'text/javascript'],
  ['/snow.js', 'snow.js', 'text/javascript'],
  ['/translation.js', 'translation.js', 'text/javascript'],
  ['/sw.js', 'sw.js', 'text/javascript'],
  ['/vendor/qrcode.js', 'vendor/qrcode.js', 'text/javascript'],
  ['/vendor/jsQR.js', 'vendor/jsQR.js', 'text/javascript'],
];
const assets = Object.fromEntries(await Promise.all(files.map(async ([path, name, type]) => [
  path, { type, body: await readFile(name, 'utf8') },
])));
// Open pages compare this with /version to notice a new deployment.
const version = createHash('sha256').update(JSON.stringify(assets)).digest('hex').slice(0, 16);
if (!assets['/app.js'].body.includes("const buildVersion = 'dev';")) throw new Error('buildVersion is missing from app.js');
assets['/app.js'].body = assets['/app.js'].body.replace("const buildVersion = 'dev';", "const buildVersion = '" + version + "';");
assets['/version'] = { type: 'text/plain', body: version };
await mkdir('dist/server', { recursive: true });
const worker = (await readFile('worker.js', 'utf8')).replace("import { assets } from './assets.js';", () => 'const assets = ' + JSON.stringify(assets) + ';');
await writeFile('dist/server/index.js', worker);
