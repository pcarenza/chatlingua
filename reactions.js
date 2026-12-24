// Emoji reactions to messages, used by saved chats and by the chat in a call.
export const reactionEmojis = ['👍', '❤️', '👎', '😂', '😮', '😢'];

// Any single emoji is accepted, so a later version can offer more of them.
const emojiPattern = /^\p{Extended_Pictographic}\ufe0f?\p{Emoji_Modifier}?(\u200d\p{Extended_Pictographic}\ufe0f?\p{Emoji_Modifier}?)*$/u;
export const validReaction = emoji => typeof emoji === 'string' && emoji.length <= 16 && emojiPattern.test(emoji);

// The emojis to choose from. choose gets the new emoji, or null when mine is tapped again to take it back.
export function reactionBar(t, mine, choose) {
  const bar = document.createElement('div');
  bar.className = 'reaction-bar';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', t('Reactions'));
  for (const emoji of reactionEmojis) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = emoji;
    button.setAttribute('aria-pressed', String(emoji === mine));
    button.addEventListener('click', () => choose(emoji === mine ? null : emoji));
    bar.append(button);
  }
  return bar;
}

// Shows who reacted at the end of a message. reactions is a list of [name, emoji], without an emoji for no reaction.
export function showReactions(row, reactions) {
  row.querySelector(':scope > .chat-reactions')?.remove();
  const given = reactions.filter(([, emoji]) => emoji);
  if (!given.length) return;
  const shown = document.createElement('div');
  shown.className = 'chat-reactions';
  for (const emoji of new Set(given.map(([, emoji]) => emoji))) {
    const names = given.filter(([, other]) => other === emoji).map(([name]) => name);
    const badge = document.createElement('span');
    badge.setAttribute('role', 'img');
    badge.textContent = names.length > 1 ? emoji + ' ' + names.length : emoji;
    badge.title = names.join(', ') + ': ' + emoji;
    badge.setAttribute('aria-label', badge.title);
    shown.append(badge);
  }
  row.append(shown);
}

// Calls open(target) after a long press in the container. Not every phone browser reports one as a context menu,
// so it is timed here too.
export function onLongPress(container, open) {
  const ignored = 'button, a, input, audio, video';
  let timer, start;
  let held = false;
  const cancel = () => clearTimeout(timer);
  container.addEventListener('pointerdown', event => {
    cancel();
    held = false;
    if (!event.isPrimary || event.button !== 0 || event.target.closest(ignored)) return;
    start = event;
    timer = setTimeout(() => { held = true; open(event.target); }, 500);
  });
  container.addEventListener('pointermove', event => {
    if (start && Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) > 10) cancel();
  });
  // The click that may follow must not open a photo or close the menu again.
  const release = () => { cancel(); setTimeout(() => { held = false; }, 50); };
  document.addEventListener('pointerup', release);
  document.addEventListener('pointercancel', release);
  container.addEventListener('click', event => {
    if (!held) return;
    held = false;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  container.addEventListener('contextmenu', event => {
    if (!matchMedia('(pointer: coarse)').matches || event.target.closest(ignored)) return;
    cancel();
    if (open(event.target)) event.preventDefault();
  });
}
