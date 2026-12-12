// Publishes the last built Android app, with the version.json that installed apps use to notice it.
import { execSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const build = 'android/app/build/outputs/apk/debug/';
const output = 'outputs/apk-public/';
const metadata = JSON.parse(readFileSync(build + 'output-metadata.json', 'utf8'));
if (metadata.applicationId !== 'com.chatlingua.app.cloudflare') throw new Error('Build the Cloudflare app first.');
const { versionCode: code, versionName: name, outputFile } = metadata.elements[0];
mkdirSync(output, { recursive: true });
copyFileSync(build + outputFile, output + 'ChatLingua-Cloudflare.apk');
copyFileSync('downloads/_headers', output + '_headers');
writeFileSync(output + 'version.json', JSON.stringify({ code, name }));
console.log('Publishing Android app ' + name + ' (' + code + ')');
execSync('npx --yes wrangler@4.167.0 deploy --config downloads/wrangler.toml', { stdio: 'inherit' });
