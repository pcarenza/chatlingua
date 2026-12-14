// Service worker: shows call and message notifications delivered by Web Push.
const origin = self.location.origin;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

const closeRing = async room => {
  for (const notification of await self.registration.getNotifications({ tag: 'ring-' + room })) notification.close();
};

const openWindows = async () => (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
  .filter(client => client.url.startsWith(origin));
const codePattern = /^[a-f0-9]{12}$/;

// One notification per contact. The message itself is encrypted, so it can't be shown.
async function showMessage({ sender, name }) {
  if ((await openWindows()).some(client => client.visibilityState === 'visible')) return;
  await self.registration.showNotification('New message from ' + (String(name ?? '').slice(0, 60) || 'Someone'), {
    tag: 'chat-' + sender,
    renotify: true,
    data: { chat: sender },
  });
}

self.addEventListener('push', event => {
  let message;
  try { message = event.data?.json(); } catch { return; }
  if (message?.type === 'message' && codePattern.test(message.sender ?? '')) return event.waitUntil(showMessage(message));
  if (!message || !/^[a-f0-9]{36}$/.test(message.room ?? '')) return;
  if (message.type === 'cancel') return event.waitUntil(closeRing(message.room));
  if (message.type !== 'ring') return;
  const name = String(message.name ?? '').slice(0, 60) || 'Someone';
  event.waitUntil((async () => {
    await self.registration.showNotification('Incoming call from ' + name, {
      body: 'ChatLingua video call',
      tag: 'ring-' + message.room,
      renotify: true,
      requireInteraction: true,
      data: { room: message.room },
      actions: [{ action: 'answer', title: 'Answer' }, { action: 'decline', title: 'Decline' }],
    });
    // Best effort: dismiss the notification when the ring runs out.
    await new Promise(resolve => setTimeout(resolve, 45_000));
    await closeRing(message.room);
  })());
});

self.addEventListener('notificationclick', event => {
  const { room, chat } = event.notification.data ?? {};
  event.notification.close();
  // After #, so the contact code isn't sent to the server.
  if (codePattern.test(chat ?? '')) return event.waitUntil(openApp({ type: 'chat', code: chat }, '/#chat=' + chat));
  if (!/^[a-f0-9]{36}$/.test(room ?? '')) return;
  if (event.action === 'decline') {
    event.waitUntil(fetch('/api/contacts/decline', {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ room }),
    }).catch(() => {}));
    return;
  }
  event.waitUntil(openApp({ type: 'answer', room }, '/?answer=' + room));
});

// Uses an open tab if there is one.
async function openApp(message, url) {
  const [existing] = await openWindows();
  if (!existing) return self.clients.openWindow(url);
  await existing.focus().catch(() => {});
  existing.postMessage(message);
}
