/** The chat list says who wrote or reacted last (lib/utils/conversation-preview.ts). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const file = path.resolve(__dirname, '../lib/utils/conversation-preview.ts');
const mod = { exports: {} };
new Function('module', 'exports', ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(mod, mod.exports);

const chat = (extra) => ({ participants: [{ id: 'ali', firstName: 'Ali', lastName: 'Khan' }], ...extra });
const preview = (extra) => mod.exports.conversationPreview(chat(extra), 'me');
const message = (senderId, messageText = 'Thanks\n a lot') => ({ senderId, messageText });
const reaction = (userId, messageText = 'Thanks') => ({ userId, emoji: '👍', messageText });

test('their message carries their first name, yours carries ticks', () => {
  assert.deepEqual(preview({ lastMessage: message('ali') }), { sender: 'Ali', ticks: false, text: 'Thanks a lot' });
  assert.deepEqual(preview({ lastMessage: message('me') }), { sender: null, ticks: true, text: 'Thanks a lot' });
});

test('a newer reaction takes the line', () => {
  assert.equal(preview({ lastMessage: message('me'), lastReaction: reaction('ali') }).text, 'Ali reacted 👍 to “Thanks”');
  assert.equal(preview({ lastMessage: message('ali'), lastReaction: reaction('me') }).text, 'You reacted 👍 to “Thanks”');
  assert.equal(preview({ lastMessage: message('me'), lastReaction: reaction('ali', '') }).text, 'Ali reacted 👍 to a file');
});

test('somebody who left the chat is never taken for you', () => {
  assert.deepEqual(preview({ participants: [], lastMessage: message('ali') }), { sender: null, ticks: false, text: 'Thanks a lot' });
  assert.match(preview({ participants: [], lastMessage: message('me'), lastReaction: reaction('ali') }).text, /^They reacted/);
});

test('an empty chat says so', () => {
  assert.deepEqual(preview({ lastMessage: null }), { sender: null, ticks: false, text: 'No messages yet' });
});
