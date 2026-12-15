import { internalMutation, mutation, query, type QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { v } from "convex/values";
import { requireRoomManager, requireRoomResourceAccess, resolveParticipant } from "./lib/roomAccess";
import { livekitRoomNameFor } from "./lib/roomIdentity";
import { checkSpeechReportRateLimit } from "./lib/rateLimit";
import { keepSpeech, withSpeakerNames } from "./lib/speakers";

const mapRecording = (doc: any) => {
  const { _id, _creationTime, ...rest } = doc;
  return { id: _id, ...rest };
};

// Both the live indicator and the atomic reservation must see an in-progress start.
const activeRecording = async (ctx: QueryCtx, roomId: Id<"rooms">) => {
  const candidates = await Promise.all(["starting", "recording"].map(status =>
    ctx.db.query("recordings")
      .withIndex("by_room_status", q => q.eq("roomId", roomId).eq("status", status))
      .first(),
  ));
  return candidates.filter(row => row !== null)
    .sort((a, b) => a.startedAt - b.startedAt || a._creationTime - b._creationTime)[0];
};

export const currentForRoom = query({
  args: { roomId: v.id("rooms"), accessToken: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireRoomResourceAccess(ctx, args.roomId, args.accessToken);
    const active = await activeRecording(ctx, args.roomId);
    return active ? mapRecording(active) : null;
  },
});

export const listForOrg = query({
  args: { recent: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const auth = (ctx as any).auth;
    const identity = auth?.getUserIdentity ? await auth.getUserIdentity() : null;
    if (!identity) return [];
    const externalId = identity.subject;

    const membership = await ctx.db
      .query("orgMemberships")
      .withIndex("by_user", (q: any) => q.eq("userId", externalId))
      .first();
    if (!membership) return [];

    const recordings = ctx.db.query("recordings")
      .withIndex("by_org", q => q.eq("orgId", membership.orgId));
    const rows = args.recent ? await recordings.order("desc").take(3) : await recordings.collect();

    return Promise.all(rows.map(async row => {
      const transcript = await ctx.db.query("transcripts")
        .withIndex("by_recording", q => q.eq("recordingId", row._id))
        .order("desc")
        .first();
      return { ...mapRecording(row), transcriptStatus: transcript?.status ?? null };
    }));
  },
});

export const getById = query({
  args: { id: v.id("recordings") },
  handler: async (ctx, args) => {
    const rec = await ctx.db.get(args.id);
    if (rec) {
      await requireRoomResourceAccess(ctx, (rec as any).roomId);
    }
    return rec ? mapRecording(rec) : null;
  },
});

export const transcriptForRecording = query({
  args: { recordingId: v.id("recordings") },
  handler: async (ctx, args) => {
    const recording = await ctx.db.get(args.recordingId);
    if (!recording) return null;
    await requireRoomResourceAccess(ctx, recording.roomId);
    const transcript = await ctx.db
      .query("transcripts")
      .withIndex("by_recording", (q: any) => q.eq("recordingId", args.recordingId))
      .first();
    return transcript ? await withSpeakerNames(ctx, recording, transcript) : null;
  },
});

export const latestTranscriptForRoom = query({
  args: { roomId: v.id("rooms"), accessToken: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireRoomResourceAccess(ctx, args.roomId, args.accessToken);
    const recordings = ctx.db.query("recordings")
      .withIndex("by_room", q => q.eq("roomId", args.roomId))
      .order("desc");

    for await (const recording of recordings) {
      const transcript = await ctx.db
        .query("transcripts")
        .withIndex("by_recording", (q: any) => q.eq("recordingId", recording._id))
        .first();
      if (transcript) return await withSpeakerNames(ctx, recording, transcript);
    }
    return null;
  },
});

export const infoForControl = query({
  args: { roomId: v.id("rooms") },
  handler: async (ctx, args) => {
    const auth = (ctx as any).auth;
    const identity = auth?.getUserIdentity ? await auth.getUserIdentity() : null;
    if (!identity) {
      throw new Error("You must be signed in to manage recordings");
    }
    const { room, externalId } = await requireRoomManager(ctx, args.roomId);
    const orgId = (room as any).orgId;

    return {
      roomId: args.roomId,
      roomSlug: (room as any).slug as string,
      livekitRoomName: livekitRoomNameFor(room as any),
      orgId: orgId ?? null,
      externalId,
    };
  },
});

/** Spans reach back at most this far; a device sends what it has every 10 seconds. */
const SPEECH_MAX_AGE_MS = 2 * 60 * 1000;
const SPEECH_MAX_SPANS = 100;
/** Someone counts as in the meeting while their presence heartbeat (every 30 s) is this fresh. */
const SPEECH_PRESENCE_MS = 2 * 60 * 1000;

/**
 * When the caller's own microphone was speaking during a recording, as milliseconds before now, so the
 * device's clock does not matter. Kept for a running recording, or one that ended a moment ago (the
 * last report comes after the stop), under the name the caller has in the meeting.
 */
export const reportSpeech = mutation({
  args: {
    roomId: v.id("rooms"),
    recordingId: v.id("recordings"),
    accessToken: v.optional(v.string()),
    spans: v.array(v.object({ startAgoMs: v.number(), endAgoMs: v.number() })),
  },
  handler: async (ctx, args) => {
    await requireRoomResourceAccess(ctx, args.roomId, args.accessToken);
    const identity = await resolveParticipant(ctx, args.roomId, args.accessToken);
    if (!identity) throw new Error("Join this room first");
    const now = Date.now();
    // Only someone who is in the meeting, under the name everyone sees there.
    const presence = await ctx.db.query("roomPresence")
      .withIndex("by_room_user", q => q.eq("roomId", args.roomId).eq("userId", identity))
      .first();
    if (!presence || now - presence.lastSeen > SPEECH_PRESENCE_MS) throw new Error("Join this room first");
    if (args.spans.length > SPEECH_MAX_SPANS) throw new Error("Too many spans");
    const recording = await ctx.db.get(args.recordingId);
    if (!recording || recording.roomId !== args.roomId) return;
    const running = recording.status === "starting" || recording.status === "recording";
    if (!running && !(recording.stoppedAt && now - recording.stoppedAt < SPEECH_MAX_AGE_MS)) return;
    await checkSpeechReportRateLimit(ctx, identity);
    const until = running ? now : recording.stoppedAt as number;
    const spans = args.spans
      .filter(span => Number.isFinite(span.startAgoMs) && Number.isFinite(span.endAgoMs)
        && span.endAgoMs >= 0 && span.startAgoMs > span.endAgoMs && span.startAgoMs <= SPEECH_MAX_AGE_MS)
      .map(span => ({ startAt: Math.max(now - span.startAgoMs, recording.startedAt), endAt: Math.min(now - span.endAgoMs, until) }))
      .filter(span => span.endAt > span.startAt);
    if (spans.length === 0) return;
    await keepSpeech(ctx, recording._id, identity, presence.userName.trim().slice(0, 80) || identity, spans);
  },
});

export const _insertRecording = internalMutation({
  args: {
    orgId: v.optional(v.id("organizations")),
    roomId: v.id("rooms"),
    egressId: v.optional(v.string()),
    status: v.string(),
    startedAt: v.number(),
    startedByUserId: v.string(),
    storagePath: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    return await ctx.db.insert("recordings", args);
  },
});

export const _createRecordingReservation = internalMutation({
  args: {
    orgId: v.optional(v.id("organizations")),
    roomId: v.id("rooms"),
    startedAt: v.number(),
    startedByUserId: v.string(),
    storagePath: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const active = await activeRecording(ctx, args.roomId);
    if (active) {
      return { id: active._id, created: false };
    }

    const id = await ctx.db.insert("recordings", {
      ...args,
      status: "starting",
    });
    return { id, created: true };
  },
});

export const _updateRecording = internalMutation({
  args: {
    id: v.id("recordings"),
    egressId: v.optional(v.string()),
    status: v.optional(v.string()),
    stoppedAt: v.optional(v.number()),
    durationMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const { id, ...patch } = args;
    await ctx.db.patch(id, patch);
  },
});

export const _recordEgressStarted = internalMutation({
  args: { egressId: v.string() },
  handler: async (ctx, args) => {
    const recording = await ctx.db
      .query("recordings")
      .withIndex("by_egress", (q: any) => q.eq("egressId", args.egressId))
      .first();
    if (!recording) return null;
    // Never revive a recording that already ended (webhooks can arrive out of order).
    if (recording.status === "starting") {
      await ctx.db.patch(recording._id, { status: "recording" });
    }
    return recording._id;
  },
});

export const _recordEgressEnded = internalMutation({
  args: {
    egressId: v.string(),
    status: v.string(),
    stoppedAt: v.number(),
    durationMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const recording = await ctx.db
      .query("recordings")
      .withIndex("by_egress", (q: any) => q.eq("egressId", args.egressId))
      .first();
    if (!recording) return null;

    const patch = {
      status: args.status,
      stoppedAt: args.stoppedAt,
      ...(args.durationMs === undefined ? {} : { durationMs: args.durationMs }),
    };
    await ctx.db.patch(recording._id, patch);
    return {
      recordingId: recording._id,
      storagePath: recording.storagePath ?? null,
      status: args.status,
    };
  },
});

export const _beginTranscription = internalMutation({
  args: { recordingId: v.id("recordings") },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("transcripts")
      .withIndex("by_recording", (q: any) => q.eq("recordingId", args.recordingId))
      .first();
    if (existing && (existing.status === "processing" || existing.status === "completed")) {
      return false;
    }

    const now = Date.now();
    if (existing) {
      await ctx.db.patch(existing._id, {
        status: "processing",
        error: undefined,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("transcripts", {
        recordingId: args.recordingId,
        status: "processing",
        provider: "deepgram",
        createdAt: now,
        updatedAt: now,
      });
    }
    return true;
  },
});

export const _completeTranscription = internalMutation({
  args: {
    recordingId: v.id("recordings"),
    text: v.string(),
    segments: v.optional(
      v.array(
        v.object({
          startMs: v.number(),
          endMs: v.number(),
          speaker: v.number(),
          text: v.string(),
        }),
      ),
    ),
  },
  handler: async (ctx, args) => {
    const transcript = await ctx.db
      .query("transcripts")
      .withIndex("by_recording", (q: any) => q.eq("recordingId", args.recordingId))
      .first();
    if (!transcript) return;
    await ctx.db.patch(transcript._id, {
      status: "completed",
      text: args.text,
      error: undefined,
      updatedAt: Date.now(),
      ...(args.segments === undefined ? {} : { segments: args.segments }),
    });
  },
});

export const _failTranscription = internalMutation({
  args: {
    recordingId: v.id("recordings"),
    error: v.string(),
  },
  handler: async (ctx, args) => {
    const transcript = await ctx.db
      .query("transcripts")
      .withIndex("by_recording", (q: any) => q.eq("recordingId", args.recordingId))
      .first();
    if (!transcript) return;
    await ctx.db.patch(transcript._id, {
      status: "failed",
      error: args.error.slice(0, 500),
      updatedAt: Date.now(),
    });
  },
});
