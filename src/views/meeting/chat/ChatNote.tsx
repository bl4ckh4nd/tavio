import React, { useEffect, useState } from 'react';
import { plural, t } from '@lingui/core/macro';
import { X } from 'lucide-react';
import { Avatar, IconButton } from '../../../components/ui';
import { decodeStoredText } from './chatText';
import type { ChatMessage } from './useChat';

/** How long the card stays while nobody points at it. */
export const CHAT_NOTE_MS = 6000;

/**
 * The newest unread message, as a card above the Chat control. A click opens the chat;
 * dismissed or timed out, the card goes and the count on the control stays until the chat is read.
 */
export const ChatNote: React.FC<{ unread: ChatMessage[]; onOpen: () => void }> = ({ unread, onOpen }) => {
  const [doneId, setDoneId] = useState<string | null>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const held = hovered || focused;
  const [hidden, setHidden] = useState(() => document.visibilityState === 'hidden');
  const latest = unread[unread.length - 1];
  const note = latest && latest.id !== doneId ? latest : null;

  useEffect(() => {
    if (note) return;
    setHovered(false);
    setFocused(false);
  }, [note]);

  useEffect(() => {
    const onVisibility = () => setHidden(document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  useEffect(() => {
    if (!note || held || hidden) return undefined;
    const timer = window.setTimeout(() => setDoneId(note.id), CHAT_NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [note, held, hidden]);

  if (!note) return null;
  const name = decodeStoredText(note.userName);
  const text = decodeStoredText(note.text);
  const more = unread.length - 1;
  return (
    <div
      className="mnote entry-rise-sm"
      role="status"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}
    >
      <button type="button" className="mnote__open" onClick={onOpen}>
        <Avatar name={name} size="sm" />
        <span className="mnote__who">
          <span className="truncate">{name}</span>
          <span className="mnote__time fig">{new Date(note.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
        </span>
        <span className="mnote__msg">{text || t`Sent an image`}</span>
        {more > 0 && <span className="mnote__more">{plural(more, { one: '# more message', other: '# more messages' })}</span>}
      </button>
      <IconButton onBoard label={t`Dismiss`} className="mnote__x" onClick={() => setDoneId(note.id)}>
        <X className="icon" aria-hidden="true" />
      </IconButton>
    </div>
  );
};
