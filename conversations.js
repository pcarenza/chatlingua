import { androidTranslator } from './android-bridge.js';
import { safetyCode } from './chat-crypto.js';
import { maxText, openChatStore } from './chat-store.js';
import { createChatSync } from './chat-sync.js';
import { serverTranslator, translateText } from './translation.js';

const blockedText = {
  'not-contact': 'This person is no longer a contact.',
  'not-mutual': '{name} needs to add you first.',
  'no-device': '{name} needs to open ChatLingua first.',
  full: 'Their inbox is full. Your message is queued.',
};
const delivery = {
  queued: ['Queued', '◷'], sent: ['Sent', '✓'], delivered: ['Delivered', '✓✓'],
  read: ['Read', '✓✓'], expired: ['Expired', '!'], failed: ['Failed', '!'],
};
const onlineSetting = 'chatlingua.savedChatOnlineTranslation';

export function createConversations({ t, interfaceLocale, sourceLocale, targetLocale, showOriginal, canCall, callContact,
  onConnection = () => {}, onCalls = () => {}, clearNotification = () => {} }) {
  try {
    // On unless it was turned off by tapping the logo seven times.
    if (localStorage.getItem('chatlingua.savedChat') === '0') return;
  } catch { return; }

  const make = (tag, label, parent) => {
    const node = document.createElement(tag);
    if (label) node.textContent = t(label);
    parent?.append(node);
    return node;
  };
  const button = (label, parent, action) => {
    const node = make('button', label, parent);
    node.type = 'button';
    node.onclick = action;
    return node;
  };
  const dialog = make('dialog', '', document.body);
  dialog.className = 'conversation';
  const header = make('header', '', dialog);
  const title = make('h2', '', header);
  title.id = 'conversation-title';
  dialog.setAttribute('aria-labelledby', title.id);
  const dial = button('Call', header, () => {
    if (!active || !canCall()) return;
    callContact(active.contact);
  });
  button('Close', header, () => close());
  const status = make('p', '', dialog);
  status.setAttribute('role', 'status');
  const safety = make('details', '', dialog);
  make('summary', 'Safety code', safety);
  const codeText = make('p', '', safety);
  const older = button('Load earlier messages', dialog, () => {
    active.limit += 50;
    refresh(true);
  });
  const log = make('div', '', dialog);
  log.className = 'conversation-log';
  log.setAttribute('role', 'log');
  log.setAttribute('aria-label', t('Chat messages'));
  log.tabIndex = 0;
  const kept = make('p', 'Messages are kept on this device for 30 days.', log);
  kept.className = 'conversation-kept';
  const options = make('details', '', dialog);
  make('summary', 'Translation', options);
  if (!globalThis.ChatLinguaAndroid) {
    const label = make('label', '', options);
    const checkbox = make('input', '', label);
    checkbox.type = 'checkbox';
    checkbox.checked = localStorage.getItem(onlineSetting) === '1';
    label.append(' ' + t('Allow online translation for saved chats'));
    make('p', 'Online translation sends the message text to Cloudflare.', options);
    function updatePreference() {
      checkbox.checked = localStorage.getItem(onlineSetting) === '1';
      active?.attempts.clear();
      active?.rows.forEach(entry => { entry.signature = ''; });
      refresh();
    }
    checkbox.addEventListener('change', () => {
      localStorage.setItem(onlineSetting, checkbox.checked ? '1' : '0');
      updatePreference();
    });
    window.addEventListener('storage', event => {
      if (event.key === onlineSetting || event.key === null) updatePreference();
    });
  } else {
    make('p', 'Saved messages are translated on this device.', options);
  }
  const form = make('form', '', dialog);
  const context = make('div', '', form);
  const input = make('textarea', '', form);
  input.rows = 2;
  input.maxLength = maxText;
  input.required = true;
  input.placeholder = t('Write a message');
  input.setAttribute('aria-label', input.placeholder);
  const send = make('button', 'Send', form);
  const error = make('p', '', dialog);
  error.setAttribute('role', 'alert');
  error.hidden = true;

  let profile, store, sync, active, online, ready;
  // A chat to open once its contact is known and no call is in the way.
  let wanted;
  let contacts = new Map();
  let counts = {};
  let unreadVersion = 0;
  const buttons = new Map();
  const showError = (message = '') => {
    error.hidden = !message;
    error.textContent = message && t(message);
  };
  function labelButton(node, contact) {
    const count = counts[contact.code];
    node.textContent = count ? t('Message ({count})', { count }) : t('Message');
    node.setAttribute('aria-label', count
      ? t('Message {name}, {count} unread', { name: contact.label, count })
      : t('Message {name}', { name: contact.label }));
  }
  async function refreshUnread() {
    const version = ++unreadVersion;
    const latest = await store.unread();
    if (version !== unreadVersion) return;
    counts = latest;
    for (const [code, node] of buttons) labelButton(node, contacts.get(code));
  }
  const incoming = document.getElementById('incoming-call');
  const anchor = document.createComment('incoming-call');
  incoming.before(anchor);
  const drafts = new Map();
  const draftsKey = () => 'chatlingua.savedChatDrafts.' + profile;
  function readDrafts() {
    if (!profile) return {};
    try {
      const parsed = JSON.parse(localStorage.getItem(draftsKey()) || '{}');
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  function loadDraft(code) {
    const entry = readDrafts()[code];
    if (!entry || typeof entry !== 'object') return {};
    const text = typeof entry.text === 'string' ? entry.text : '';
    const mode = entry.mode === 'edit' || entry.mode === 'reply' ? entry.mode : undefined;
    const message = mode && entry.message && typeof entry.message === 'object'
      ? { id: entry.message.id, text: entry.message.text }
      : undefined;
    return { text, mode: message ? mode : undefined, message };
  }
  function saveDraft(code, draft) {
    if (!profile) return;
    try {
      const map = readDrafts();
      if (draft?.text || draft?.mode) {
        map[code] = {
          text: draft.text || '',
          ...(draft.mode ? {
            mode: draft.mode,
            message: draft.message ? { id: draft.message.id, text: draft.message.text } : undefined,
          } : {}),
        };
      } else {
        delete map[code];
      }
      if (Object.keys(map).length) localStorage.setItem(draftsKey(), JSON.stringify(map));
      else localStorage.removeItem(draftsKey());
    } catch {}
  }
  const viewport = document.querySelector('meta[name=viewport]');
  const defaultViewport = viewport.content;
  function close() {
    if (!active) return;
    Object.assign(active.draft, { text: input.value, mode: active.mode, message: active.message });
    saveDraft(active.contact.code, active.draft);
    viewport.content = defaultViewport;
    active.download.abort();
    for (const translator of active.translators.values()) translator.destroy();
    anchor.after(incoming);
    active = undefined;
    dialog.close();
    log.replaceChildren(kept);
    codeText.textContent = '';
    input.value = '';
    setMode();
  }
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    close();
  });
  function setMode(mode, message, persist = true) {
    context.replaceChildren();
    if (active) {
      active.mode = mode;
      active.message = message;
    }
    send.textContent = t(mode === 'edit' ? 'Save' : 'Send');
    if (mode) {
      make('span', mode === 'edit' ? 'Editing message' : 'Replying to message', context);
      if (mode === 'reply') make('blockquote', '', context).textContent = message.text;
      button(mode === 'edit' ? 'Cancel editing' : 'Cancel reply', context, () => {
        if (mode === 'edit') input.value = '';
        setMode();
        input.focus();
      });
      if (mode === 'edit') input.value = message.text;
      input.focus();
    }
    if (active && persist) {
      Object.assign(active.draft, { text: input.value, mode, message });
      saveDraft(active.contact.code, active.draft);
    }
  }
  input.addEventListener('input', () => {
    if (!active) return;
    active.draft.text = input.value;
    saveDraft(active.contact.code, active.draft);
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && matchMedia('(pointer: fine)').matches) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const screen = active;
    const text = input.value.trim();
    if (!screen || !text || send.disabled) return;
    const draft = screen.draft;
    draft.sending = true;
    send.disabled = true;
    input.readOnly = true;
    showError();
    try {
      await ready;
      const locale = screen.contact.languages?.spoken || sourceLocale();
      if (screen.mode === 'edit') await sync.edit(screen.contact.code, screen.message.id, { text, locale });
      else await sync.send(screen.contact.code, { text, locale, replyTo: screen.message?.id });
      Object.assign(draft, { text: '', mode: undefined, message: undefined });
      saveDraft(screen.contact.code, draft);
      if (active?.draft === draft) {
        input.value = '';
        active.scrollToEnd = true;
        refresh();
        setMode();
      }
    } catch {
      if (active?.draft === draft) showError('Could not save the message.');
    } finally {
      draft.sending = false;
      if (active?.draft === draft) {
        send.disabled = false;
        input.readOnly = false;
        input.focus();
      }
    }
  });

  const targetFor = screen => screen.contact.languages?.target || targetLocale();
  const onlineAllowed = () => localStorage.getItem(onlineSetting) === '1';

  async function savedBrowserTranslator(source, target, signal) {
    const api = globalThis.Translator;
    const pair = { sourceLanguage: source, targetLanguage: target };
    const unsupported = !api || await api.availability?.(pair) === 'unavailable';
    if (unsupported) {
      if (!onlineAllowed()) throw new Error('online-disabled');
      return serverTranslator(source, target);
    }
    try {
      return await api.create({ ...pair, signal });
    } catch (error) {
      if (signal.aborted || error.name === 'NotAllowedError') throw error;
      // A cold download can fail while Chrome still offers this pair. Retry once locally.
      if (await api.availability?.(pair) !== 'downloadable') throw error;
      await new Promise(resolve => setTimeout(resolve, 1000));
      signal.throwIfAborted();
      return api.create({ ...pair, signal });
    }
  }

  function queueTranslation(screen, message, target, retry = false) {
    const revision = JSON.stringify([message.id, message.edited, message.text, message.locale, target]);
    if (!retry && screen.attempts.has(revision)) return;
    screen.attempts.add(revision);
    screen.queue = screen.queue.then(async () => {
      if (active !== screen || targetFor(screen) !== target) return;
      const source = message.locale.split('-')[0];
      const language = target.split('-')[0];
      const pair = source + ':' + language;
      let translator = screen.translators.get(pair);
      if (translator?.online && !onlineAllowed()) {
        screen.translators.delete(pair);
        translator = undefined;
      }
      if (!translator) {
        if (globalThis.ChatLinguaAndroid) {
          for (const previous of screen.translators.values()) previous.destroy();
          screen.translators.clear();
          translator = await androidTranslator(source, language);
        } else translator = await savedBrowserTranslator(source, language, screen.download.signal);
        if (active !== screen) { translator?.destroy(); return; }
        screen.translators.set(pair, translator);
      }
      if (targetFor(screen) !== target || (translator.online && !onlineAllowed())) return;
      let text;
      try {
        text = await translateText(translator, message.text);
      } catch (error) {
        if (screen.translators.get(pair) === translator) screen.translators.delete(pair);
        translator.destroy();
        throw error;
      }
      if (!text?.trim()) throw new Error();
      if (active === screen && targetFor(screen) === target &&
          await store.saveTranslation(message, { text, target, online: !!translator.online })) {
        await refresh();
      }
    }).catch(reason => {
      if (active === screen && targetFor(screen) === target) showError(reason.message === 'online-disabled'
        ? 'For online translation, enable “Allow online translation for saved chats” under Translation.'
        : 'Tap the message and choose Translate to retry the language download.');
    });
  }

  function renderMessage(message, quoted) {
    const mine = message.from === 'me';
    const row = make('article');
    row.className = 'chat-message' + (mine ? ' from-self' : '') + (message.deleted ? ' deleted' : '');
    const meta = make('small', '', row);
    const time = make('time', '', meta);
    time.dateTime = new Date(message.at).toISOString();
    time.textContent = new Date(message.at).toLocaleString(interfaceLocale, { dateStyle: 'short', timeStyle: 'short' });
    if (message.edited && !message.deleted) meta.append(' · ' + t('edited'));
    if (mine && !message.deleted && delivery[message.state]) {
      const [label, ticks] = delivery[message.state];
      const receipt = make('span', '', meta);
      receipt.className = 'conversation-receipt';
      receipt.dataset.state = message.state;
      receipt.textContent = ticks;
      receipt.title = t(label);
      receipt.setAttribute('aria-label', t(label));
    }
    if (message.replyTo && !message.deleted) {
      const quote = make('blockquote', '', row);
      quote.textContent = quoted?.deleted ? t('Message deleted') : quoted?.text ?? t('Original message unavailable');
    }
    const body = make('div', '', row);
    body.dir = 'auto';
    body.textContent = message.deleted ? t('Message deleted')
      : message.kind === 'key-changed' ? t('Your contact’s encryption key changed.')
      : message.kind === 'unreadable' ? t('This message could not be decrypted.') : message.text;
    if (message.kind || message.deleted) return row;

    const original = make('div', '', row);
    original.className = 'chat-original';
    original.dir = 'auto';
    original.hidden = true;
    original.textContent = message.text;
    row.tabIndex = 0;
    row.addEventListener('click', event => { if (!event.target.closest('button')) row.focus(); });
    const actions = make('footer', '', row);
    button('Reply', actions, () => setMode('reply', message));
    const screen = active;
    const target = targetFor(screen);
    if (!mine && message.locale && message.locale.split('-')[0] !== target.split('-')[0]) {
      if (message.translation?.target === target) {
        body.textContent = message.translation.text;
        if (message.translation.online) body.title = t('Translated online');
        original.hidden = !showOriginal();
        const toggle = button(original.hidden ? 'Show original' : 'Hide original', actions, () => {
          original.hidden = !original.hidden;
          toggle.textContent = t(original.hidden ? 'Show original' : 'Hide original');
        });
      } else {
        button('Translate', actions, () => queueTranslation(screen, message, target, true));
        queueTranslation(screen, message, target);
      }
    }
    if (mine) {
      button('Edit', actions, () => setMode('edit', message));
      button('Delete', actions, () => {
        if (confirm(t('Delete this message for both of you?'))) act('remove', message.id);
      });
      if (['expired', 'failed'].includes(message.state)) button('Retry', actions, () => act('retry', message.id));
    }
    return row;
  }

  function act(action, id) {
    const screen = active;
    showError();
    sync[action](screen.contact.code, id).catch(() => {
      if (active === screen) showError('Could not save the message.');
    });
  }
  async function refresh(loadingOlder = false) {
    const screen = active;
    if (!screen) return;
    const version = ++screen.version;
    try {
      await ready;
      const code = screen.contact.code;
      const [history, peer] = await Promise.all([store.history(code, { limit: screen.limit + 1 }), store.contact(code)]);
      const key = peer?.keys?.at(-1);
      const safetyValue = key && await safetyCode(await store.identity(profile), { profile: code, key });
      if (active !== screen || version !== screen.version) return;
      title.textContent = screen.contact.label;
      status.textContent = Object.hasOwn(blockedText, peer?.blocked)
        ? t(blockedText[peer.blocked], { name: screen.contact.label })
        : online !== false ? '' : t('Offline. Messages will send when you reconnect.');
      codeText.textContent = safetyValue || t('Available after exchanging messages.');
      older.hidden = history.length <= screen.limit;
      if (!older.hidden) history.shift();
      kept.hidden = !older.hidden;
      const prevHeight = log.scrollHeight;
      const prevTop = log.scrollTop;
      const follow = prevHeight - prevTop - log.clientHeight < 35;
      const target = targetFor(screen);
      if (screen.lastTarget !== target) {
        screen.lastTarget = target;
        screen.attempts.clear();
      }
      const byId = new Map(history.map(message => [message.id, message]));
      const next = new Map();
      let cursor = kept.nextSibling;
      for (const message of history) {
        const id = message.from + ':' + message.id;
        const quote = byId.get(message.replyTo);
        const signature = JSON.stringify([message, quote, targetFor(screen), showOriginal()]);
        const old = screen.rows.get(id);
        const row = old?.signature === signature ? old.row : renderMessage(message, quote);
        if (old && old.row === cursor && old.row !== row) old.row.replaceWith(row);
        else if (row !== cursor) log.insertBefore(row, cursor);
        if (old && old.row !== row) old.row.remove();
        cursor = row.nextSibling;
        next.set(id, { row, signature });
      }
      for (const [id, { row }] of screen.rows) if (!next.has(id)) row.remove();
      screen.rows = next;
      if (loadingOlder) log.scrollTop = prevTop + log.scrollHeight - prevHeight;
      else if (follow || screen.scrollToEnd) log.scrollTop = log.scrollHeight;
      screen.scrollToEnd = false;
      if (document.hidden) return;
      clearNotification(code);
      if (history.some(message => message.unread)) await sync.markRead(code);
    } catch {
      if (active === screen) showError('Could not load the conversation.');
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
  });

  function show(contact) {
    if (!ready) initialize();
    const draft = drafts.get(contact.code) || loadDraft(contact.code);
    drafts.set(contact.code, draft);
    active = { draft, contact, limit: 50, rows: new Map(), version: 0,
      download: new AbortController(), attempts: new Set(), translators: new Map(), queue: Promise.resolve() };
    title.textContent = contact.label;
    status.textContent = '';
    older.hidden = true;
    safety.open = options.open = false;
    send.disabled = input.readOnly = !!draft.sending;
    showError();
    dialog.prepend(incoming);
    viewport.content = defaultViewport + ', interactive-widget=resizes-content';
    dialog.showModal();
    setMode(draft?.mode, draft?.message, false);
    input.value = draft?.text || '';
    input.focus();
    refresh();
  }
  function showWanted() {
    const contact = contacts.get(wanted);
    if (!contact || !canCall()) return;
    wanted = undefined;
    if (active?.contact.code === contact.code) return refresh();
    close();
    show(contact);
  }

  function initialize() {
    const owner = profile;
    ready = openChatStore().then(database => {
      if (profile !== owner) return database.close();
      store = database;
      sync = createChatSync({ store, profile, onChange(code) {
        refreshUnread().catch(() => {});
        if (active?.contact.code === code) refresh();
      }, onStatus(connected) {
        online = connected;
        onConnection(connected);
        refresh();
      }, onCalls });
      sync.start();
      return refreshUnread();
    });
    ready.catch(() => { if (owner === profile) ready = undefined; });
  }

  return {
    close,
    // Opens the chat with this contact, for example from a notification.
    open(code) {
      wanted = code;
      showWanted();
    },
    setContacts(state) {
      contacts = new Map(state.contacts.map(contact => [contact.code, contact]));
      if (!contacts.has(wanted)) wanted = undefined;
      for (const code of buttons.keys()) if (!contacts.has(code)) buttons.delete(code);
      if (active) {
        const updated = contacts.get(active.contact.code);
        if (updated) {
          const previous = targetFor(active);
          active.contact = updated;
          if (targetFor(active) !== previous) refresh();
        }
        else close();
      }
      dial.disabled = !canCall();
      if (active) title.textContent = active.contact.label;
      if (profile === state.code) return showWanted();
      close();
      sync?.stop();
      store?.close();
      sync = store = undefined;
      counts = {};
      online = undefined;
      onConnection(false);
      unreadVersion++;
      drafts.clear();
      profile = state.code;
      initialize();
      showWanted();
    },
    contactButton(contact) {
      const node = button('Message', null, () => {
        const current = contacts.get(contact.code);
        if (current) show(current);
      });
      node.className = 'conversation-open';
      buttons.set(contact.code, node);
      labelButton(node, contact);
      return node;
    },
  };
}
