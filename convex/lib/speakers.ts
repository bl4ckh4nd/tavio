/**
 * A recording mixes every voice into one track, so the transcript only knows "speaker 0, 1, …".
 * During the recording each device reports when its own microphone was speaking. A diarized speaker
 * is the person whose microphone spoke longest while that speaker's segments ran.
 */

export type Span = { startAt: number; endAt: number }
export type SpeechReport = { identity: string; name: string; spans: Span[] }
type Segment = { startMs: number; endMs: number; speaker: number }

/** Below this share of a speaker's talk time nobody is named: better "Speaker 2" than a wrong name. */
const MIN_SHARE = 0.3

/** Where the recorded file begins on the server's clock. LiveKit reports the end and the file's length. */
export const recordingFileStart = (recording: { startedAt: number; stoppedAt?: number; durationMs?: number }) =>
  recording.stoppedAt && recording.durationMs ? recording.stoppedAt - recording.durationMs : recording.startedAt

/** Diarized speaker number → name. Reports later in the list win for a person's name. */
export const speakerNames = (segments: Segment[], fileStart: number, reports: SpeechReport[]) => {
  const names = new Map(reports.map(report => [report.identity, report.name]))
  const talk = new Map<number, number>()
  const overlap = new Map<number, Map<string, number>>()
  for (const segment of segments) {
    const from = fileStart + segment.startMs
    const to = fileStart + segment.endMs
    if (to <= from) continue
    talk.set(segment.speaker, (talk.get(segment.speaker) ?? 0) + to - from)
    const scores = overlap.get(segment.speaker) ?? new Map<string, number>()
    overlap.set(segment.speaker, scores)
    for (const report of reports) {
      for (const span of report.spans) {
        const shared = Math.min(to, span.endAt) - Math.max(from, span.startAt)
        if (shared > 0) scores.set(report.identity, (scores.get(report.identity) ?? 0) + shared)
      }
    }
  }
  const result: Record<number, string> = {}
  for (const [speaker, scores] of overlap) {
    const [identity, shared] = [...scores].sort((a, b) => b[1] - a[1])[0] ?? []
    if (identity && shared >= MIN_SHARE * (talk.get(speaker) ?? 0)) result[speaker] = names.get(identity) as string
  }
  return result
}

/** The transcript with a name on each segment whose speaker could be matched, and where its file starts. */
export const withSpeakerNames = async (ctx: any, recording: any, transcript: any) => {
  const fileStart = recordingFileStart(recording)
  const segments = transcript.segments ?? []
  const reports = segments.length === 0 ? [] : await ctx.db
    .query("speechSpans")
    .withIndex("by_recording", (q: any) => q.eq("recordingId", recording._id))
    .collect()
  const named = speakerNames(segments, fileStart, reports)
  return {
    ...transcript,
    startedAt: fileStart,
    segments: segments.map((segment: Segment) => (named[segment.speaker] ? { ...segment, speakerName: named[segment.speaker] } : segment)),
  }
}
