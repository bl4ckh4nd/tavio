import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@lingui/react/macro', () => ({
  Trans: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@lingui/core/macro', () => ({
  t: (strings: TemplateStringsArray, ...values: unknown[]) => strings.reduce((result, part, index) => `${result}${part}${values[index] ?? ''}`, ''),
}));

import { formatTranscriptTime, TranscriptPanel, transcriptAsText, transcriptDocument, transcriptSegmentStart } from './TranscriptPanel';

describe('TranscriptPanel', () => {
  afterEach(() => cleanup());

  it('formats and seeks timestamped transcript segments', () => {
    expect(formatTranscriptTime(3723)).toBe('1:02:03');
    expect(transcriptSegmentStart({ startMs: 12_500 })).toBe(12.5);
    const onSeek = vi.fn();

    render(<TranscriptPanel transcript={{ status: 'completed', segments: [{ id: 'a', startMs: 12_500, text: 'Welcome' }] }} onSeek={onSeek} />);
    fireEvent.click(screen.getByRole('button', { name: 'Seek to 0:12' }));

    expect(onSeek).toHaveBeenCalledWith(12.5);
    expect(screen.getByText('Welcome')).toBeInTheDocument();
  });

  it('writes a transcript as plain text with time and speaker, or its text when it has no segments', () => {
    expect(transcriptAsText({ segments: [
      { startMs: 12_500, speaker: 0, text: 'Welcome' },
      { startMs: 14_000, text: '' },
      { startMs: 3_723_000, speakerName: 'Ada', text: 'Bye' },
    ] })).toBe('[0:12] Speaker 1: Welcome\n[1:02:03] Ada: Bye');
    expect(transcriptAsText({ text: '  Just text  ', segments: [] })).toBe('Just text');
  });

  it('heads the file with the room, the day and who spoke, and times each line by the clock', () => {
    const startedAt = new Date(2026, 11, 15, 10, 0, 0).getTime();
    const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const file = transcriptDocument('Weekly', [{ startedAt, segments: [
      { startMs: 12_500, speaker: 0, speakerName: 'Ada', text: 'Welcome' },
      { startMs: 20_000, speaker: 1, text: 'Hi' },
    ] }]);
    expect(file).toBe([
      'Weekly – transcript',
      new Date(startedAt).toLocaleDateString([], { dateStyle: 'full' }),
      'Speakers: Ada',
      '',
      `[${clock(startedAt + 12_500)}] Ada: Welcome`,
      `[${clock(startedAt + 20_000)}] Speaker 2: Hi`,
      '',
    ].join('\n'));
  });

  it('offers the download only when there is text', () => {
    const onDownload = vi.fn();
    const { rerender } = render(<TranscriptPanel transcript={{ status: 'processing' }} onDownload={onDownload} />);
    expect(screen.queryByRole('button', { name: /Download/ })).toBeNull();
    rerender(<TranscriptPanel transcript={{ status: 'completed', text: 'Hello' }} onDownload={onDownload} />);
    fireEvent.click(screen.getByRole('button', { name: /Download/ }));
    expect(onDownload).toHaveBeenCalled();
  });

  it('says so when the transcript query failed', () => {
    render(<TranscriptPanel failed />);
    expect(screen.getByRole('alert')).toHaveTextContent('The transcript could not be loaded.');
  });

  it('shows processing and failure states without transcript text', () => {
    const { rerender } = render(<TranscriptPanel transcript={{ status: 'processing' }} />);
    expect(screen.getByText('The transcript will appear here when processing finishes.')).toBeInTheDocument();

    rerender(<TranscriptPanel transcript={{ status: 'failed', error: 'Provider unavailable' }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Provider unavailable');
  });
});
