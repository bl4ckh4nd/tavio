import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../../../convex/_generated/api';
import { withoutError } from '../../../hooks/useQueryResult';
import { useMeetingQuery } from '../useMeetingQuery';

// Chat state that outlives the panel: messages, the unread ones for the toolbar badge and the card over it, and the unsent draft.
export const useChat = ({
  roomId,
  roomAccessToken,
  isOpen,
}: {
  roomId: string | undefined;
  roomAccessToken: string | undefined;
  isOpen: boolean;
}) => {
  const chatResult = useMeetingQuery(api.chat.list, roomId ? { roomId, accessToken: roomAccessToken } : 'skip');
  const messages = withoutError(chatResult);
  const failed = chatResult instanceof Error;
  const loading = roomId ? chatResult === undefined : false;
  const [draft, setDraft] = useState('');
  // The history the meeting opens with counts as read.
  const [lastReadTs, setLastReadTs] = useState<number>(() => Date.now());

  const markRead = useCallback((timestamp?: number) => {
    const latest = timestamp ?? (messages && messages.length > 0 ? messages[messages.length - 1].timestamp : Date.now());
    setLastReadTs(latest);
  }, [messages]);

  // Messages that arrive while the panel is open count as read; while it is closed they stay unread.
  useEffect(() => {
    const latest = messages?.[messages.length - 1]?.timestamp;
    if (isOpen && latest) setLastReadTs(prev => Math.max(prev, latest));
  }, [messages, isOpen]);

  const unread = useMemo(
    () => (isOpen || !messages ? [] : messages.filter(m => m.timestamp > lastReadTs)),
    [messages, isOpen, lastReadTs],
  );

  return { messages, loading, failed, unread, unreadCount: unread.length, markRead, draft, setDraft };
};

export type ChatState = ReturnType<typeof useChat>;
export type ChatMessage = NonNullable<ChatState['messages']>[number];
