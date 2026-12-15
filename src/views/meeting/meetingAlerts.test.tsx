import React from 'react';
import { EventEmitter } from 'events';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@lingui/react/macro', () => ({
  Trans: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@lingui/core/macro', () => ({
  t: (strings: TemplateStringsArray, ...values: unknown[]) => strings.reduce((result, part, index) => `${result}${part}${values[index] ?? ''}`, ''),
  plural: (count: number, forms: { other: string }) => forms.other.replace('#', String(count)),
}));

const room = Object.assign(new EventEmitter(), { localParticipant: { identity: 'me' } });
vi.mock('@livekit/components-react', () => ({
  useRoomContext: () => room,
  useLocalParticipant: () => ({ localParticipant: room.localParticipant }),
}));

vi.mock('./assistant/assistantParticipant', () => ({
  isAssistant: (participant: { identity: string }) => participant.identity === 'vivo',
  usePeople: () => [],
}));

import { MeetingAlerts, type AlertPreferences } from './meetingAlerts';

const shown: Array<{ title: string; body?: string; tag?: string }> = [];
class FakeNotification {
  static permission: NotificationPermission = 'granted';
  static throws = false;
  onclick: (() => void) | null = null;
  constructor(title: string, options: NotificationOptions) {
    if (FakeNotification.throws) throw new TypeError('Illegal constructor. Use ServiceWorkerRegistration.showNotification() instead.');
    shown.push({ title, body: options.body, tag: options.tag });
  }
  close() {}
}

const prefs: AlertPreferences = { joins: true, chat: true, sound: false, asked: true };
const message = (id: string, userId: string, timestamp: number, text = 'Hello') =>
  ({ id, userId, userName: userId, text, timestamp }) as any;

describe('meeting alerts', () => {
  let focused = false;
  beforeEach(() => {
    vi.useFakeTimers();
    shown.length = 0;
    focused = false;
    FakeNotification.permission = 'granted';
    FakeNotification.throws = false;
    vi.stubGlobal('Notification', FakeNotification);
    vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
    document.title = 'Tavio';
  });
  afterEach(() => {
    cleanup();
    room.removeAllListeners();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('tells about people who join while Tavio is in the background, several in one notification', () => {
    render(<MeetingAlerts preferences={prefs} roomName="Weekly" messages={[]} />);
    room.emit('participantConnected', { identity: 'me', name: 'Me' });
    room.emit('participantConnected', { identity: 'vivo', name: 'Vivo' });
    room.emit('participantConnected', { identity: 'ada', name: 'Ada' });
    room.emit('participantConnected', { identity: 'gus', name: 'Gus' });
    expect(shown).toEqual([
      { title: 'Ada joined', body: 'Weekly', tag: 'tavio-join' },
      { title: '2 people joined', body: 'Ada, Gus · Weekly', tag: 'tavio-join' },
    ]);

    act(() => { vi.advanceTimersByTime(5000); });
    room.emit('participantConnected', { identity: 'eve', name: 'Eve' });
    expect(shown.at(-1)).toEqual({ title: 'Eve joined', body: 'Weekly', tag: 'tavio-join' });

    focused = true;
    room.emit('participantConnected', { identity: 'bo', name: 'Bo' });
    expect(shown).toHaveLength(3);
  });

  it('respects the switch for joins', () => {
    render(<MeetingAlerts preferences={{ ...prefs, joins: false }} roomName="Weekly" messages={[]} />);
    room.emit('participantConnected', { identity: 'ada', name: 'Ada' });
    expect(shown).toEqual([]);
  });

  it('tells about new chat messages from others, not the history or my own', () => {
    const history = [message('1', 'ada', 100)];
    const { rerender } = render(<MeetingAlerts preferences={prefs} roomName="Weekly" messages={history} />);
    expect(shown).toEqual([]);
    rerender(<MeetingAlerts preferences={prefs} roomName="Weekly" messages={[...history, message('2', 'me', 200), message('3', 'gus', 300, 'Look')]} />);
    expect(shown).toEqual([{ title: 'gus in the chat', body: 'Look', tag: 'tavio-chat' }]);
  });

  it('counts in the tab title when the browser does not allow notifications, until Tavio is back in front', () => {
    FakeNotification.permission = 'default';
    render(<MeetingAlerts preferences={prefs} roomName="Weekly" messages={[]} />);
    room.emit('participantConnected', { identity: 'ada', name: 'Ada' });
    expect(document.title).toBe('(1) Ada joined');
    room.emit('participantConnected', { identity: 'gus', name: 'Gus' });
    expect(document.title).toBe('(2) 2 people joined');
    expect(shown).toEqual([]);

    focused = true;
    window.dispatchEvent(new Event('focus'));
    expect(document.title).toBe('Tavio');
  });

  it('counts in the tab title where the browser allows notifications but refuses to show one', () => {
    FakeNotification.throws = true;
    render(<MeetingAlerts preferences={prefs} roomName="Weekly" messages={[]} />);
    room.emit('participantConnected', { identity: 'ada', name: 'Ada' });
    expect(document.title).toBe('(1) Ada joined');
  });
});
