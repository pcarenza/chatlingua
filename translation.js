export async function browserTranslator(source, target) {
  // Stop waiting if the browser stalls while downloading a language pack.
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 10_000);
  try {
    const deadline = new Promise((_, reject) => {
      abort.signal.addEventListener('abort', () => reject(new Error('Translation timed out.')));
    });
    return await Promise.race([
      globalThis.Translator.create({ sourceLanguage: source, targetLanguage: target, signal: abort.signal }),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function serverTranslator(source, target) {
  return {
    online: true,
    async translate(text) {
      const response = await fetch('/api/translate', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, source, target }),
      });
      if (!response.ok) throw new Error('Translation is unavailable.');
      return (await response.json()).text;
    },
    destroy() {},
  };
}

export async function translateText(translator, text) {
  const chunkSize = translator.online ? 900 : globalThis.ChatLinguaAndroid ? 300 : 0;
  if (!chunkSize || text.length <= (translator.online ? chunkSize : 600)) return translator.translate(text);
  const characters = Array.from(text);
  const parts = [];
  while (characters.length) {
    const limit = Math.min(characters.length, chunkSize);
    let split = limit;
    if (limit < characters.length) {
      while (split > 0 && !/\s/u.test(characters[split])) split--;
      if (split === 0) split = limit;
    }
    parts.push(characters.splice(0, split).join(''));
  }
  const translated = await Promise.all(parts.map(part => part.trim() && translator.translate(part.trim())));
  return translated.join(' ');
}

