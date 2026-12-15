import { useEffect } from 'react';
import { useMutation } from 'convex/react';
import { useRoomContext } from '@livekit/components-react';
import { ParticipantEvent } from 'livekit-client';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';

const FLUSH_MS = 10_000;

/**
 * While the room records, tells the server when this device's microphone spoke, so the transcript can
 * put names to its speakers. Times go as "ms ago", so a wrong clock on this device does not matter.
 */
export const SpeechReports: React.FC<{
  roomId: string;
  recordingId: string;
  accessToken?: string;
  /** Leaving calls this first: a client's mutations run in order, so the last batch lands before presence goes. */
  flushRef: React.MutableRefObject<(() => void) | null>;
}> = ({ roomId, recordingId, accessToken, flushRef }) => {
  const room = useRoomContext();
  const report = useMutation(api.recordings.reportSpeech);

  useEffect(() => {
    const participant = room.localParticipant;
    let spans: Array<{ start: number; end: number }> = [];
    let open: number | null = participant.isSpeaking ? performance.now() : null;
    const onSpeaking = (speaking: boolean) => {
      const now = performance.now();
      if (speaking && open === null) open = now;
      if (!speaking && open !== null) {
        spans.push({ start: open, end: now });
        open = null;
      }
    };
    const flush = () => {
      const now = performance.now();
      if (open !== null) {
        spans.push({ start: open, end: now });
        open = now;
      }
      if (spans.length === 0) return;
      const batch = spans.slice(-100);
      spans = [];
      void report({
        roomId: roomId as Id<'rooms'>,
        recordingId: recordingId as Id<'recordings'>,
        accessToken,
        spans: batch.map(span => ({ startAgoMs: Math.round(now - span.start), endAgoMs: Math.round(now - span.end) })),
      }).catch(() => undefined);
    };
    participant.on(ParticipantEvent.IsSpeakingChanged, onSpeaking);
    const timer = window.setInterval(flush, FLUSH_MS);
    flushRef.current = flush;
    return () => {
      flushRef.current = null;
      participant.off(ParticipantEvent.IsSpeakingChanged, onSpeaking);
      window.clearInterval(timer);
      flush();
    };
  }, [room, report, roomId, recordingId, accessToken, flushRef]);

  return null;
};
