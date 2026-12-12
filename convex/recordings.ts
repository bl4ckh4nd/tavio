import { internalMutation, query, type QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { v } from "convex/values";
import { requireRoomManager, requireRoomResourceAccess } from "./lib/roomAccess";
import { livekitRoomNameFor } from "./lib/roomIdentity";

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
    return await ctx.db
      .query("transcripts")
      .withIndex("by_recording", (q: any) => q.eq("recordingId", args.recordingId))
      .first();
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
      if (transcript) return transcript;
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
