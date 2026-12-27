import type { ConversationSummary } from '@/lib/types/messaging';

export interface ConversationPreview {
  /** First name of whoever wrote it. Null when that was you, or nobody. */
  sender: string | null;
  text: string;
  /** Your own message, so its sent and seen ticks belong beside it. */
  ticks: boolean;
}

const oneLine = (text?: string | null) => (text || '').replace(/\s+/g, ' ').trim();

/**
 * The last thing that happened in a chat, and who did it.
 * The mobile app's inbox (`features/messaging/rows.ts`) says the same.
 */
export function conversationPreview(
  { participants, lastMessage, lastReaction }: Pick<ConversationSummary, 'participants' | 'lastMessage' | 'lastReaction'>,
  currentUserId?: string | null,
): ConversationPreview {
  // Missing when the other person has deleted the chat, so "not found" is not "you".
  const firstName = (userId: string) => participants.find((p) => p.id === userId)?.firstName?.trim() || null;

  if (lastReaction) {
    const who = lastReaction.userId === currentUserId ? 'You' : firstName(lastReaction.userId) || 'They';
    const what = oneLine(lastReaction.messageText);
    return { sender: null, ticks: false, text: `${who} reacted ${lastReaction.emoji} to ${what ? `“${what}”` : 'a file'}` };
  }
  if (!lastMessage) return { sender: null, ticks: false, text: 'No messages yet' };

  const mine = lastMessage.senderId === currentUserId;
  return {
    sender: mine ? null : firstName(lastMessage.senderId),
    ticks: mine,
    text: oneLine(lastMessage.messageText) || 'Sent a file',
  };
}
