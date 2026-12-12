// Where saved chats are kept: IndexedDB in browsers, SQLite in the Android app. chat-store.js decides what is saved.
//
// Both offer transact(names, mode, work). It calls work with a table for each name, saves every change or none, and
// resolves once the changes are on disk. In work, only wait for tables. It can run again if another window was faster.
//   get(key), all(), by(index, value)         read; without a value, by finds every record in the index
//   page(chat, { before, limit })             the newest messages before a message, newest first
//   put(record), add(record), delete(key)     change; add fails if the record exists

const result = request => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export async function openBrowserDatabase() {
  const opening = indexedDB.open('chatlingua-chat', 1);
  opening.onupgradeneeded = () => {
    const db = opening.result;
    db.createObjectStore('meta');
    db.createObjectStore('contacts', { keyPath: 'code' });
    // from is "me" or "them", so a contact can never replace one of my messages by reusing its ID.
    const messages = db.createObjectStore('messages', { keyPath: ['chat', 'from', 'id'] });
    messages.createIndex('time', ['chat', 'at', 'from', 'id']);
    messages.createIndex('unread', 'unread');
    messages.createIndex('readPending', 'readPending');
    db.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true }).createIndex('id', 'id', { unique: true });
  };
  const db = await result(opening);
  // Lets a newer version of the app in another tab upgrade the database.
  db.onversionchange = () => db.close();

  const table = store => ({
    get: key => result(store.get(key)),
    all: () => result(store.getAll()),
    by: (index, value) => result(store.index(index).getAll(value)),
    page(chat, { before, limit }) {
      const end = before ? [chat, before.at, before.from, before.id] : [chat, []];
      return new Promise((resolve, reject) => {
        const page = [];
        const request = store.index('time').openCursor(IDBKeyRange.bound([chat], end, false, true), 'prev');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor || page.length >= limit) return resolve(page);
          page.push(cursor.value);
          cursor.continue();
        };
      });
    },
    // Only meta needs a separate key.
    put: (record, key) => { store.put(record, key); },
    add: record => { store.add(record); },
    delete: key => { store.delete(key); },
    clear: () => { store.clear(); },
  });

  return {
    close: () => db.close(),
    async transact(names, mode, work) {
      const transaction = db.transaction(names, mode, mode === 'readwrite' ? { durability: 'strict' } : undefined);
      const done = new Promise((resolve, reject) => {
        transaction.oncomplete = resolve;
        transaction.onabort = () => reject(transaction.error ?? new Error('Not saved'));
      });
      done.catch(() => {});
      try {
        const value = await work(...names.map(name => table(transaction.objectStore(name))));
        await done;
        return value;
      } catch (error) {
        try { transaction.abort(); } catch { /* already finished */ }
        throw error;
      }
    },
  };
}

// What the Android app needs to find a record again. tag is a second way to look it up; a message is never both
// unread and waiting to be reported as read.
const layouts = {
  state: { key: ({ name }) => name },
  contacts: { key: ({ code }) => code },
  messages: {
    key: ({ chat, from, id }) => [chat, from, id],
    chat: ({ chat }) => chat,
    position: ({ at }) => at,
    tag: ({ unread, readPending }) => unread ? 'unread' : readPending ? 'readPending' : undefined,
  },
  outbox: { key: ({ seq }) => seq, position: ({ seq }) => seq, tag: ({ id }) => id },
};
const tagFor = (index, value) => index === 'id' ? value : index;

// bridge.chatRead(query) returns { revision, rows }. bridge.chatCommit({ revision, changes }) saves everything or, if
// something else was saved since that revision, returns false. Both take and return JSON and finish before returning,
// so a message is on disk before the tap that sent it is over.
export async function openAndroidDatabase(bridge, browser) {
  const changed = new Error('Changed in another window');

  function begin() {
    let revision = null;
    const changes = new Map();
    const read = query => {
      const { revision: now, rows } = JSON.parse(bridge.chatRead(JSON.stringify(query)));
      revision ??= now;
      if (now !== revision) throw changed;
      return rows;
    };
    function table(store) {
      const { key: keyOf, chat, position, tag } = layouts[store];
      const text = key => JSON.stringify(key);
      const name = key => store + text(key);
      const get = key => {
        const change = changes.get(name(key));
        if (change) return change.value === null ? undefined : JSON.parse(change.value);
        return read({ store, key: text(key) })[0];
      };
      // Includes what this transaction changed so far.
      const find = (query, matches) => [
        ...read({ store, ...query }).filter(record => !changes.has(name(keyOf(record)))),
        ...[...changes.values()].filter(change => change.store === store && change.value !== null && matches(change))
          .map(({ value }) => JSON.parse(value)),
      ];
      const put = record => {
        const key = keyOf(record);
        changes.set(name(key), {
          store, key: text(key), value: JSON.stringify(record), chat: chat?.(record), position: position?.(record), tag: tag?.(record),
        });
      };
      return {
        get: async key => get(key),
        all: async () => find({}, () => true),
        by: async (index, value) => find({ tag: tagFor(index, value) }, change => change.tag === tagFor(index, value)),
        page: async (chat, { before, limit }) =>
          read({ store, chat, limit, ...before && { before: { position: before.at, key: text(keyOf(before)) } } }),
        put,
        add(record) {
          if (store === 'outbox') {
            if (find({ tag: record.id }, change => change.tag === record.id).length) throw new Error('Already queued');
            // A number is never used twice, so a late answer about a deleted item can't reach a newer one.
            const state = table('state');
            const { last } = state.peek('outbox') ?? { last: 0 };
            record = { ...record, seq: last + 1 };
            state.put({ name: 'outbox', last: record.seq });
          } else if (get(keyOf(record))) throw new Error('Already saved');
          put(record);
        },
        delete: key => { changes.set(name(key), { store, key: text(key), value: null }); },
        peek: get,
      };
    }
    return {
      table,
      commit: () => !changes.size || JSON.parse(bridge.chatCommit(JSON.stringify({ revision, changes: [...changes.values()] }))),
    };
  }

  async function attempt(names, work) {
    for (let tries = 0; tries < 10; tries++) {
      const transaction = begin();
      try {
        const value = await work(...names.map(transaction.table));
        if (transaction.commit()) return value;
      } catch (error) {
        if (error !== changed) throw error;
      }
    }
    throw new Error('Not saved');
  }
  // One at a time, so only another window can get in between.
  let last = Promise.resolve();
  const transact = (names, mode, work) => {
    const running = last.then(() => attempt(names, work));
    last = running.catch(() => {});
    return running;
  };

  // Apps before 0.1.7 kept chats in IndexedDB. They move in one transaction, so it can't stop halfway. The old copy is
  // deleted the next time the app starts, once the new one has proven to open again.
  const moving = ['contacts', 'messages', 'outbox'];
  await navigator.locks.request('chatlingua-chat-move', async () => {
    const moved = await transact(['state'], 'readonly', state => state.get('moved'));
    if (!moved) {
      const old = await browser.transact(moving, 'readonly', (...tables) => Promise.all(tables.map(table => table.all())));
      await transact(['state', ...moving], 'readwrite', (state, ...tables) => {
        tables.forEach((table, i) => old[i].forEach(record => table.put(record)));
        state.put({ name: 'outbox', last: Math.max(0, ...old[2].map(({ seq }) => seq)) });
        state.put({ name: 'moved', messages: old[1].length });
      });
    } else if (!moved.cleared) {
      await browser.transact(moving, 'readwrite', (...tables) => tables.forEach(table => table.clear()));
      await transact(['state'], 'readwrite', state => state.put({ ...moved, cleared: true }));
    }
  });
  return { transact };
}
