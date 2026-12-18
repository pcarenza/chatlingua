// Photos and GIFs, shared by calls and saved chats: preparing them for sending, checking what arrives, and the full-screen viewer.

export const photoMaxBytes = 10_000_000;
export const photoTypes = { jpg: 'image/jpeg', gif: 'image/gif' };
const longestSide = 2048;
const notAPhoto = 'Choose a photo (JPEG, PNG, WebP or GIF).';

const startsWith = (bytes, text) => [...text].every((char, i) => bytes[i] === char.charCodeAt(0));
const isGif = bytes => startsWith(bytes, 'GIF87a') || startsWith(bytes, 'GIF89a');

// The label in quotes, previews and call chat.
export const photoLabel = (mime, t = text => text) => '🖼️ ' + (mime === photoTypes.gif ? 'GIF' : t('Photo'));

// Looks at the first bytes, because the type a sender announces proves nothing.
export function validPhoto(bytes, mime) {
  if (!bytes || bytes.length > photoMaxBytes) return false;
  if (mime === photoTypes.gif) return bytes.length >= 6 && isGif(bytes);
  return mime === photoTypes.jpg && bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

async function decode(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    // Some browsers can't decode a file this way, but can show it in an image.
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      return image;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

// Resolves { blob, mime }. The error's message is an English text for the person; callers translate it.
export async function preparePhoto(file) {
  const head = new Uint8Array(await file.slice(0, 6).arrayBuffer());
  // A GIF is sent as it is, so that it keeps moving.
  if (isGif(head)) {
    if (file.size > photoMaxBytes) throw new Error('GIFs can be up to 10 MB.');
    return { blob: file.slice(0, file.size, photoTypes.gif), mime: photoTypes.gif };
  }
  let source;
  try {
    source = await decode(file);
    const width = source.width || source.naturalWidth;
    const height = source.height || source.naturalHeight;
    if (!width || !height) throw new Error('Empty');
    const scale = Math.min(1, longestSide / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    // A transparent PNG would turn black as a JPEG.
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    // Drawing again leaves out the EXIF data, with the place where the photo was taken.
    const blob = await new Promise(resolve => canvas.toBlob(resolve, photoTypes.jpg, 0.85));
    if (!blob || blob.size > photoMaxBytes) throw new Error('Too big');
    return { blob, mime: photoTypes.jpg };
  } catch {
    throw new Error(notAPhoto);
  } finally {
    source?.close?.();
  }
}

let viewer;
// Shows a photo full screen. t translates the buttons; the viewer's address for the photo is revoked when it closes.
export function openPhotoViewer(blob, label, t = text => text) {
  if (!viewer) {
    const dialog = document.createElement('dialog');
    dialog.className = 'photo-viewer';
    const bar = document.createElement('div');
    const close = document.createElement('button');
    close.type = 'button';
    const share = document.createElement('button');
    share.type = 'button';
    const save = document.createElement('a');
    const image = document.createElement('img');
    bar.append(close, share, save);
    dialog.append(bar, image);
    close.addEventListener('click', () => dialog.close());
    // Escape and Android's Back.
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      dialog.close();
    });
    dialog.addEventListener('close', () => {
      image.removeAttribute('src');
      if (viewer.url) URL.revokeObjectURL(viewer.url);
      viewer.url = undefined;
    });
    // A tap on the dark area closes it too.
    dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
    viewer = { dialog, close, share, save, image };
  }
  const { dialog, close, share, save, image } = viewer;
  if (viewer.url) URL.revokeObjectURL(viewer.url);
  const url = viewer.url = URL.createObjectURL(blob);
  const name = 'photo.' + (blob.type === photoTypes.gif ? 'gif' : 'jpg');
  const file = new File([blob], name, { type: blob.type });
  const canShare = Boolean(navigator.canShare?.({ files: [file] }));
  close.textContent = t('Close');
  share.textContent = t('Share');
  share.hidden = !canShare;
  share.onclick = () => navigator.share({ files: [file] }).catch(() => {});
  save.textContent = t('Save');
  save.hidden = canShare;
  save.href = url;
  save.download = name;
  image.alt = label;
  image.src = url;
  dialog.setAttribute('aria-label', label);
  // Moved last in the page, so that Back closes this one first.
  if (!dialog.open) {
    document.body.append(dialog);
    dialog.showModal();
  }
}
