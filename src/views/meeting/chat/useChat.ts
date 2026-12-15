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
  // Server times only: the history the meeting opens with counts as read, whatever this device's clock says.
  const [lastReadTs, setLastReadTs] = useState<number | null>(null);
  const latest = messages ? (messages[messages.length - 1]?.timestamp ?? 0) : null;

  const markRead = useCallback(() => {
    if (latest !== null) setLastReadTs(latest);
  }, [latest]);

  // The first snapshot, and anything that arrives while the panel is open, counts as read.
  useEffect(() => {
    if (latest === null) return;
    if (isOpen || lastReadTs === null) setLastReadTs(prev => Math.max(prev ?? 0, latest));
  }, [latest, isOpen, lastReadTs]);

  const unread = useMemo(
    () => (isOpen || !messages || lastReadTs === null ? [] : messages.filter(m => m.timestamp > lastReadTs)),
    [messages, isOpen, lastReadTs],
  );

  return { messages, loading, failed, unread, unreadCount: unread.length, markRead, draft, setDraft };
};

export type ChatState = ReturnType<typeof useChat>;
export type ChatMessage = NonNullable<ChatState['messages']>[number];
