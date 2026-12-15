import React, { useEffect, useRef, useState } from 'react';
import { Trans } from '@lingui/react/macro';
import { plural, t } from '@lingui/core/macro';
import { Bell } from 'lucide-react';
import { useLocalParticipant, useRoomContext } from '@livekit/components-react';
import { RoomEvent, type RemoteParticipant } from 'livekit-client';
import { Button } from '../../components/ui';
import { isAssistant, usePeople } from './assistant/assistantParticipant';
import { decodeStoredText } from './chat/chatText';
import type { ChatMessage } from './chat/useChat';

/**
 * Tells people who work in another window that someone joined or wrote in the chat: with the
 * system's notification while the browser allows it, otherwise with a count in the tab title.
 * Nothing happens while Tavio is in front; the new tile or the chat card shows it there.
 */

export type AlertPreferences = { joins: boolean; chat: boolean; sound: boolean; asked: boolean };

const STORAGE_KEY = 'tavio:meeting-alerts';
const DEFAULTS: AlertPreferences = { joins: true, chat: true, sound: false, asked: false };
/** People who join within this time of each other share one notification. */
export const JOIN_BATCH_MS = 5000;
const ASK_AFTER_MS = 3000;

export function readAlertPreferences(): AlertPreferences {
  try {
    return { ...DEFAULTS, ...JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}') };
  } catch {
    return DEFAULTS;
  }
}

export function writeAlertPreferences(preferences: AlertPreferences): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // Private windows may refuse storage; the choice then lasts for this meeting.
  }
}

/** 'unsupported' where the page cannot notify at all, as Chrome on Android without a service worker. */
export const notificationPermission = (): NotificationPermission | 'unsupported' =>
  typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;

const inBackground = () => document.visibilityState === 'hidden' || !document.hasFocus();

/** Replaces the tab title while Tavio is in the background and puts it back on return. */
const useTitleCount = () => {
  const state = useRef<{ title: string; count: number } | null>(null);
  useEffect(() => {
    const restore = () => {
      if (!state.current || inBackground()) return;
      document.title = state.current.title;
      state.current = null;
    };
    document.addEventListener('visibilitychange', restore);
    window.addEventListener('focus', restore);
    return () => {
      document.removeEventListener('visibilitychange', restore);
      window.removeEventListener('focus', restore);
      if (state.current) document.title = state.current.title;
    };
  }, []);
  return (text: string) => {
    state.current = { title: state.current?.title ?? document.title, count: (state.current?.count ?? 0) + 1 };
    document.title = `(${state.current.count}) ${text}`;
  };
};

export const MeetingAlerts: React.FC<{
  preferences: AlertPreferences;
  roomName: string;
  messages: ChatMessage[] | undefined;
}> = ({ preferences, roomName, messages }) => {
  const room = useRoomContext();
  const showInTitle = useTitleCount();
  const prefs = useRef(preferences);
  prefs.current = preferences;

  const alert = useRef((kind: 'join' | 'chat', title: string, body: string) => {
    if (notificationPermission() === 'granted') {
      try {
        const notification = new Notification(title, { body, tag: `tavio-${kind}`, silent: !prefs.current.sound });
        notification.onclick = () => {
          window.focus();
          notification.close();
        };
        return;
      } catch {
        // Chrome on Android reports the permission but only notifies through a service worker.
      }
    }
    showInTitle(title);
  });

  useEffect(() => {
    let batch: string[] = [];
    let timer: number | undefined;
    const onJoin = (participant: RemoteParticipant) => {
      if (isAssistant(participant) || participant.identity === room.localParticipant.identity) return;
      if (!prefs.current.joins || !inBackground()) return;
      batch = [...batch, participant.name || t`Guest`];
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { batch = []; }, JOIN_BATCH_MS);
      const [first] = batch;
      // The same tag replaces the notification that is still showing.
      alert.current(
        'join',
        batch.length === 1 ? t`${first} joined` : plural(batch.length, { other: '# people joined' }),
        batch.length === 1 ? roomName : `${batch.join(', ')} · ${roomName}`,
      );
    };
    room.on(RoomEvent.ParticipantConnected, onJoin);
    return () => {
      room.off(RoomEvent.ParticipantConnected, onJoin);
      window.clearTimeout(timer);
    };
  }, [room, roomName]);

  // Only messages that arrive while the meeting is open; the history it loads with is not news.
  const seen = useRef<number | null>(null);
  useEffect(() => {
    if (!messages) return;
    const latest = messages[messages.length - 1]?.timestamp ?? 0;
    if (seen.current === null) {
      seen.current = latest;
      return;
    }
    const since = seen.current;
    seen.current = Math.max(since, latest);
    if (!prefs.current.chat || !inBackground()) return;
    for (const message of messages) {
      if (message.timestamp <= since || message.userId === room.localParticipant.identity) continue;
      const name = decodeStoredText(message.userName);
      alert.current('chat', t`${name} in the chat`, decodeStoredText(message.text).slice(0, 140) || t`Sent an image`);
    }
  }, [messages, room]);

  return null;
};

/** Asks once, while someone waits alone, whether Tavio may notify them when people arrive. */
export const AlertsHint: React.FC<{ preferences: AlertPreferences; onChange: (preferences: AlertPreferences) => void }> = ({ preferences, onChange }) => {
  const people = usePeople();
  const { localParticipant } = useLocalParticipant();
  const alone = people.length === 0 && !!localParticipant;
  const [due, setDue] = useState(false);
  const ask = alone && !preferences.asked && preferences.joins && notificationPermission() === 'default';

  useEffect(() => {
    if (!ask) {
      setDue(false);
      return undefined;
    }
    const timer = window.setTimeout(() => setDue(true), ASK_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [ask]);

  if (!ask || !due) return null;
  const answer = async (allow: boolean) => {
    if (allow) await Notification.requestPermission().catch(() => 'default');
    onChange({ ...preferences, asked: true });
  };
  return (
    <div className="mtoast mhint stock stock--lift" role="dialog" aria-labelledby="alerts-hint-title">
      <p id="alerts-hint-title" className="mhint__title"><Trans>Let you know when someone joins?</Trans></p>
      <p className="mhint__list"><Trans>You can work in another window meanwhile. Tavio shows a short notification at the edge of your screen.</Trans></p>
      <p className="mhint__note"><Trans>Your browser asks for permission next. You can change this in Settings at any time.</Trans></p>
      <div className="mhint__acts">
        <Button variant="ghost" size="sm" onClick={() => void answer(false)}><Trans>Not now</Trans></Button>
        <Button size="sm" onClick={() => void answer(true)}><Bell className="icon" aria-hidden="true" /><Trans>Notify me</Trans></Button>
      </div>
    </div>
  );
};
