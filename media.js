// What sound and video files are, shared by calls and saved chats.

export const mediaTypes = { mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'video/mp4' };
export const mediaLabel = media => (media.format === 'mp4' ? '🎬 ' : '🎵 ') + media.name;
// The kind of file message that carries this format.
export const mediaKind = format => (format === 'mp4' ? 'video' : 'audio');
const controlCharacters = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

// Looks at the file's first bytes, because phones often report the wrong type.
export async function mediaFormat(file) {
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const text = String.fromCharCode(...bytes);
  if (text.startsWith('ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2)) return 'mp3';
  if (text.slice(4, 8) !== 'ftyp' || text.slice(8, 10) === 'qt') return;
  return /^M4[AB]/.test(text.slice(8, 11)) || file.type.startsWith('audio/') || /\.m4a$/i.test(file.name) ? 'm4a' : 'mp4';
}

// A name that is shown as text only: no control characters, at most 120 long. The format stands in for an empty one.
export const cleanMediaName = (name, format) =>
  name.replace(controlCharacters, '').trim().slice(0, 120).replace(/[\ud800-\udbff]$/, '').trim() || format;
export const validMediaName = name => typeof name === 'string' && name.length >= 1 && name.length <= 120 && name.replace(controlCharacters, '') === name;
