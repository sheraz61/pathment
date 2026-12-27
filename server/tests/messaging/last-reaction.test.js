'use strict';

/** The chat list names whoever reacted last, when that is newer than the last message. */

const messagingService = require('../../src/services/messagingService');
const { cleanDb, createUser } = require('../helpers/seed');

describe('the latest reaction in the chat list', () => {
  let alice;
  let bob;
  let conversationId;
  let message;

  const row = async (userId) => (await messagingService.listConversations(userId)).find((c) => c.id === conversationId);
  const send = async (from, messageText) => (await messagingService.sendMessage(from.id, { conversationId, messageText })).message;

  beforeEach(async () => {
    await cleanDb();
    alice = await createUser({ role: 'mentor', email: 'alice@test.com', firstName: 'Alice' });
    bob = await createUser({ role: 'mentor', email: 'bob@test.com', firstName: 'Bob' });
    conversationId = (await messagingService.createOrGetDirectConversation(alice.id, bob.id)).id;
    message = await send(alice, 'Well done');
  });

  it('is null until somebody reacts', async () => {
    expect((await row(alice.id)).lastReaction).toBeNull();
  });

  it('reaches both people, and tells both of them live', async () => {
    const result = await messagingService.toggleReaction(bob.id, message.id, '👍');
    expect([...result.participantIds].sort()).toEqual([alice.id, bob.id].sort());

    const expected = { messageId: message.id, userId: bob.id, emoji: '👍', messageText: 'Well done' };
    expect((await row(alice.id)).lastReaction).toMatchObject(expected);
    expect((await row(bob.id)).lastReaction).toMatchObject(expected);
    expect((await messagingService.getConversationByIdForUser(conversationId, alice.id)).lastReaction).toMatchObject(expected);
  });

  it('shows the newest one, changed emoji included', async () => {
    const second = await send(alice, 'Again');
    await messagingService.toggleReaction(bob.id, message.id, '👍');
    await messagingService.toggleReaction(alice.id, second.id, '🎉');
    expect((await row(alice.id)).lastReaction).toMatchObject({ userId: alice.id, emoji: '🎉' });
    await messagingService.toggleReaction(bob.id, message.id, '❤️');
    expect((await row(alice.id)).lastReaction).toMatchObject({ userId: bob.id, emoji: '❤️', messageText: 'Well done' });
  });

  it('goes when the reaction is taken back or a message follows', async () => {
    await messagingService.toggleReaction(bob.id, message.id, '👍');
    await messagingService.toggleReaction(bob.id, message.id, '👍');
    expect((await row(alice.id)).lastReaction).toBeNull();

    await messagingService.toggleReaction(bob.id, message.id, '👍');
    await send(alice, 'Next one');
    expect((await row(alice.id)).lastReaction).toBeNull();
  });

  it('does not bring back a message the reader deleted', async () => {
    await messagingService.deleteConversation(alice.id, conversationId);
    await messagingService.createOrGetDirectConversation(alice.id, bob.id);
    await messagingService.toggleReaction(bob.id, message.id, '👍');

    expect((await row(alice.id)).lastReaction).toBeNull();
    expect((await row(bob.id)).lastReaction).toMatchObject({ emoji: '👍' });
  });

  it('does not leak between chats', async () => {
    const carol = await createUser({ role: 'mentor', email: 'carol@test.com', firstName: 'Carol' });
    const other = await messagingService.createOrGetDirectConversation(alice.id, carol.id);
    await messagingService.sendMessage(alice.id, { conversationId: other.id, messageText: 'Hi Carol' });
    await messagingService.toggleReaction(bob.id, message.id, '👍');

    const list = await messagingService.listConversations(alice.id);
    expect(list.find((c) => c.id === other.id).lastReaction).toBeNull();
    expect(list.find((c) => c.id === conversationId).lastReaction).not.toBeNull();
  });
});
