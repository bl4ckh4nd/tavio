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
/** Pauses shorter than this join two spans; the speaking signal flickers between words. */
const JOIN_GAP_MS = 1000
/** Bounds what one recording keeps, so reading its transcript stays within a query's budget. */
export const MAX_SPEAKERS = 40
export const MAX_SPANS_PER_SPEAKER = 1500

/** Sorted, without overlaps, short pauses closed: each millisecond counts once. */
export const mergeSpans = (spans: Span[]): Span[] => {
  const merged: Span[] = []
  for (const span of [...spans].sort((a, b) => a.startAt - b.startAt)) {
    const last = merged[merged.length - 1]
    if (last && span.startAt <= last.endAt + JOIN_GAP_MS) last.endAt = Math.max(last.endAt, span.endAt)
    else merged.push({ startAt: span.startAt, endAt: span.endAt })
  }
  return merged
}

/** One row per person and recording; a new person past the limit, or spans past it, are not kept. */
export const keepSpeech = async (ctx: any, recordingId: any, identity: string, name: string, spans: Span[]) => {
  const existing = await ctx.db
    .query("speechSpans")
    .withIndex("by_recording_identity", (q: any) => q.eq("recordingId", recordingId).eq("identity", identity))
    .first()
  if (existing) {
    const merged = mergeSpans([...existing.spans, ...spans])
    if (merged.length <= MAX_SPANS_PER_SPEAKER) await ctx.db.patch(existing._id, { name, spans: merged })
    return
  }
  const speakers = await ctx.db
    .query("speechSpans")
    .withIndex("by_recording_identity", (q: any) => q.eq("recordingId", recordingId))
    .take(MAX_SPEAKERS)
  if (speakers.length >= MAX_SPEAKERS) return
  await ctx.db.insert("speechSpans", { recordingId, identity, name, spans: mergeSpans(spans) })
}

/** Where the recorded file begins on the server's clock. LiveKit reports the end and the file's length. */
export const recordingFileStart = (recording: { startedAt: number; stoppedAt?: number; durationMs?: number }) =>
  recording.stoppedAt && recording.durationMs ? recording.stoppedAt - recording.durationMs : recording.startedAt

/** Diarized speaker number → name, from each person's sorted spans without overlaps. */
export const speakerNames = (segments: Segment[], fileStart: number, reports: SpeechReport[]) => {
  const talk = new Map<number, number>()
  const overlap = new Map<number, Map<number, number>>()
  for (const segment of segments) {
    const from = fileStart + segment.startMs
    const to = fileStart + segment.endMs
    if (to <= from) continue
    talk.set(segment.speaker, (talk.get(segment.speaker) ?? 0) + to - from)
    const scores = overlap.get(segment.speaker) ?? new Map<number, number>()
    overlap.set(segment.speaker, scores)
    reports.forEach((report, index) => {
      const { spans } = report
      // The first span that ends after the segment starts, then on while spans start before it ends.
      let low = 0
      let high = spans.length
      while (low < high) {
        const mid = (low + high) >> 1
        if (spans[mid].endAt <= from) low = mid + 1
        else high = mid
      }
      for (let i = low; i < spans.length && spans[i].startAt < to; i++) {
        const shared = Math.min(to, spans[i].endAt) - Math.max(from, spans[i].startAt)
        if (shared > 0) scores.set(index, (scores.get(index) ?? 0) + shared)
      }
    })
  }
  const result: Record<number, string> = {}
  for (const [speaker, scores] of overlap) {
    const [index, shared] = [...scores].sort((a, b) => b[1] - a[1])[0] ?? []
    if (index !== undefined && shared >= MIN_SHARE * (talk.get(speaker) ?? 0)) result[speaker] = reports[index].name
  }
  return result
}

/** The transcript with a name on each segment whose speaker could be matched, and where its file starts. */
export const withSpeakerNames = async (ctx: any, recording: any, transcript: any) => {
  const fileStart = recordingFileStart(recording)
  const segments = transcript.segments ?? []
  const reports = segments.length === 0 ? [] : await ctx.db
    .query("speechSpans")
    .withIndex("by_recording_identity", (q: any) => q.eq("recordingId", recording._id))
    .take(MAX_SPEAKERS)
  const named = speakerNames(segments, fileStart, reports)
  return {
    ...transcript,
    startedAt: fileStart,
    segments: segments.map((segment: Segment) => (named[segment.speaker] ? { ...segment, speakerName: named[segment.speaker] } : segment)),
  }
}
