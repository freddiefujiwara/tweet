import { describe, it, expect, vi } from "vitest";
import {
  buildTweetWriteTools,
  validateImages,
  NOT_SIGNED_IN,
  SESSION_CHANGED,
} from "../src/webmcpWriteTools.js";

// All network is mocked: every backend call is a vi.fn that resolves
// dummy data. Nothing is posted, sent or marked for real.
const OWNER = { kind: "owner", token: "owner-session" };
const SHARE = { kind: "share", token: "share-token" };

const conversations = [
  {
    conversation_id: "d1",
    participants: [{ name: "Carol", username: "carol" }],
    unread: true,
    messages: [{ event_id: "e1", text: "hi", created_at: "2026-12-03T00:00:00Z" }],
  },
  {
    conversation_id: "d2",
    participants: [],
    unread: false,
    messages: [{ event_id: "e9", text: "old", created_at: "2026-11-01T00:00:00Z" }],
  },
];

function setup({ session = OWNER, ...over } = {}) {
  const state = { session };
  const deps = {
    currentSession: vi.fn(() => state.session),
    post: vi.fn(async () => ({ ok: true, url: "https://x.com/i/status/1", verifiedText: "hello" })),
    replyComment: vi.fn(async () => ({ ok: true, url: "https://x.com/i/status/2", verifiedText: "thanks" })),
    listDms: vi.fn(async () => ({ ok: true, conversations })),
    markDmRead: vi.fn(async () => ({ ok: true })),
    replyDm: vi.fn(async () => ({ ok: true, conversation_id: "d1", event_id: "e2" })),
    revokeShare: vi.fn(async () => ({ ok: true })),
    refreshComments: vi.fn(),
    refreshDms: vi.fn(),
    showShareRevoked: vi.fn(),
    ...over,
  };
  const list = buildTweetWriteTools(deps);
  const byName = Object.fromEntries(list.map((t) => [t.name, t]));
  return { state, deps, list, byName };
}

const backendCalls = (deps) =>
  ["post", "replyComment", "listDms", "markDmRead", "replyDm", "revokeShare"].reduce(
    (n, k) => n + deps[k].mock.calls.length,
    0,
  );

// Valid input for each tool.
const valid = {
  post_to_x: { text: "hello" },
  reply_to_comment: { comment_id: "c1", text: "thanks" },
  send_dm_reply: { conversation_id: "d1", text: "hi back" },
  mark_dm_read: { conversation_id: "d1" },
  revoke_share_link: {},
};

describe("tweet WebMCP write tools", () => {
  it("are write tools with object schemas; all are marked destructive", () => {
    const { list } = setup();
    expect(list.map((t) => t.name)).toEqual(Object.keys(valid));
    for (const t of list) {
      expect(t.name).toMatch(/^[a-z_]+$/);
      expect(t.inputSchema.type).toBe("object");
      expect(t.annotations.readOnlyHint).toBe(false);
      expect(t.annotations.destructiveHint).toBe(true);
    }
    // Outward tools say so in their description.
    expect(list[0].description).toMatch(/posts publicly/);
    expect(list[1].description).toMatch(/posts publicly/);
    expect(list[2].description).toMatch(/other people .* will read/);
    expect(list[3].description).toMatch(/may see that it was read/);
  });

  it.each(Object.keys(valid))("%s refuses when not signed in and calls nothing", async (name) => {
    const { byName, deps } = setup({ session: null });
    expect(await byName[name].execute(valid[name])).toEqual({ error: NOT_SIGNED_IN });
    expect(backendCalls(deps)).toBe(0);
  });

  it.each(Object.keys(valid))(
    "%s stops when the session switches between the start and the request",
    async (name) => {
      const { byName, deps, state } = setup();
      // First check (start) sees the owner session; the check right
      // before the request sees a share link instead.
      deps.currentSession.mockImplementationOnce(() => OWNER);
      state.session = SHARE;
      expect(await byName[name].execute(valid[name])).toEqual({ error: SESSION_CHANGED });
      expect(backendCalls(deps)).toBe(0);
    },
  );

  it.each(Object.keys(valid))(
    "%s returns no result and refreshes nothing when the session ends during the request",
    async (name) => {
      const { byName, deps, state } = setup();
      for (const k of ["post", "replyComment", "listDms", "markDmRead", "replyDm", "revokeShare"]) {
        const inner = deps[k].getMockImplementation();
        deps[k].mockImplementation(async (...args) => {
          const out = await inner(...args);
          state.session = null; // signed out while the request ran
          return out;
        });
      }
      const result = await byName[name].execute(valid[name]);
      expect(result).toEqual({ error: SESSION_CHANGED });
      expect(JSON.stringify(result)).not.toMatch(/x\.com|e2/);
      expect(deps.refreshComments).not.toHaveBeenCalled();
      expect(deps.refreshDms).not.toHaveBeenCalled();
      expect(deps.showShareRevoked).not.toHaveBeenCalled();
    },
  );

  it("treats another token of the same kind as a changed session", async () => {
    const { byName, deps, state } = setup();
    deps.post.mockImplementation(async () => {
      state.session = { kind: "owner", token: "someone-else" };
      return { ok: true, url: "https://x.com/i/status/1" };
    });
    expect(await byName.post_to_x.execute({ text: "hi" })).toEqual({ error: SESSION_CHANGED });
  });

  describe("post_to_x", () => {
    it("posts the text with the session and returns the URL, never the token", async () => {
      const { byName, deps } = setup();
      const out = await byName.post_to_x.execute({ text: "hello" });
      expect(out).toEqual({ ok: true, url: "https://x.com/i/status/1", verified_text: "hello", images: 0 });
      expect(deps.post).toHaveBeenCalledWith(OWNER, "hello", []);
      expect(JSON.stringify(out)).not.toContain("owner-session");
    });

    it("works with a share link session and reports a staging dry run", async () => {
      const { byName, deps } = setup({ session: SHARE, post: vi.fn(async () => ({ ok: true, dry_run: true })) });
      expect(await byName.post_to_x.execute({ text: "hello" })).toEqual({
        ok: true,
        dry_run: true,
        url: null,
        verified_text: null,
        images: 0,
      });
      expect(deps.post).toHaveBeenCalledWith(SHARE, "hello", []);
    });

    it("validates the text", async () => {
      const { byName, deps } = setup();
      expect((await byName.post_to_x.execute({})).error).toMatch(/text is required/);
      expect((await byName.post_to_x.execute({ text: "   " })).error).toMatch(/text is required/);
      expect((await byName.post_to_x.execute({ text: 5 })).error).toMatch(/text is required/);
      expect((await byName.post_to_x.execute({ text: "a".repeat(281) })).error).toMatch(/281 characters/);
      expect(deps.post).not.toHaveBeenCalled();
      expect((await byName.post_to_x.execute({ text: "🙂".repeat(280) })).ok).toBe(true);
    });

    it("sends valid images and rejects bad ones", async () => {
      const { byName, deps } = setup();
      const out = await byName.post_to_x.execute({
        text: "pic",
        images: [{ type: "image/png", data: "data:image/png;base64,iVBORw0KGgo=" }],
      });
      expect(out.images).toBe(1);
      expect(deps.post).toHaveBeenCalledWith(OWNER, "pic", [{ type: "image/png", data: "iVBORw0KGgo=" }]);
      expect((await byName.post_to_x.execute({ text: "x", images: [{ type: "image/bmp", data: "AAAA" }] })).error)
        .toMatch(/type must be/);
    });

    it("explains backend errors and network failures", async () => {
      const { byName, deps } = setup();
      deps.post.mockResolvedValueOnce({ ok: false, error: "duplicate" });
      expect((await byName.post_to_x.execute({ text: "a" })).error).toBe("Could not post: duplicate");
      deps.post.mockResolvedValueOnce({ ok: false, error: "unauthorized" });
      expect((await byName.post_to_x.execute({ text: "a" })).error).toMatch(/expired or the share link was revoked/);
      deps.post.mockRejectedValueOnce(new Error("offline"));
      expect((await byName.post_to_x.execute({ text: "a" })).error).toBe("Could not post: offline");
    });
  });

  describe("validateImages", () => {
    it("accepts nothing, and checks count, type, data and size", () => {
      expect(validateImages(undefined)).toEqual({ media: [] });
      expect(validateImages("x").error).toMatch(/array/);
      expect(validateImages(Array(5).fill({ type: "image/png", data: "AAAA" })).error).toMatch(/At most 4/);
      expect(validateImages([{ type: "image/png", data: "not base64!" }]).error).toMatch(/base64/);
      expect(validateImages([{ type: "image/png", data: "" }]).error).toMatch(/base64/);
      expect(validateImages([{ type: "image/png", data: "A".repeat(7 * 1024 * 1024) }]).error).toMatch(/5 MB/);
      expect(validateImages([{ type: "image/jpeg", data: "AA\nAA" }])).toEqual({
        media: [{ type: "image/jpeg", data: "AAAA" }],
      });
    });
  });

  describe("reply_to_comment", () => {
    it("replies, or quote-reposts, and refreshes the comment inbox", async () => {
      const { byName, deps } = setup();
      expect(await byName.reply_to_comment.execute({ comment_id: "c1", text: "thanks" })).toEqual({
        ok: true,
        comment_id: "c1",
        as_quote: false,
        url: "https://x.com/i/status/2",
        verified_text: "thanks",
      });
      expect(deps.replyComment).toHaveBeenCalledWith(OWNER, "c1", "thanks", false);
      expect(deps.refreshComments).toHaveBeenCalledTimes(1);
      await byName.reply_to_comment.execute({ comment_id: 7, text: "q", as_quote: true });
      expect(deps.replyComment).toHaveBeenLastCalledWith(OWNER, "7", "q", true);
    });

    it("validates input", async () => {
      const { byName, deps } = setup();
      expect((await byName.reply_to_comment.execute({ text: "a" })).error).toMatch(/comment_id is required/);
      expect((await byName.reply_to_comment.execute({ comment_id: "c1" })).error).toMatch(/text is required/);
      expect((await byName.reply_to_comment.execute({ comment_id: "c1", text: "a".repeat(300) })).error)
        .toMatch(/maximum is 280/);
      expect((await byName.reply_to_comment.execute({ comment_id: "c1", text: "a", as_quote: "yes" })).error)
        .toMatch(/as_quote/);
      expect(deps.replyComment).not.toHaveBeenCalled();
    });

    it("does not refresh when the reply failed", async () => {
      const { byName, deps } = setup({ replyComment: vi.fn(async () => ({ ok: false, error: "rate limited" })) });
      expect((await byName.reply_to_comment.execute(valid.reply_to_comment)).error).toMatch(/rate limited/);
      expect(deps.refreshComments).not.toHaveBeenCalled();
    });
  });

  describe("send_dm_reply", () => {
    it("sends and refreshes the DM inbox", async () => {
      const { byName, deps } = setup({ session: SHARE });
      expect(await byName.send_dm_reply.execute({ conversation_id: "d1", text: "hi back" })).toEqual({
        ok: true,
        conversation_id: "d1",
        event_id: "e2",
      });
      expect(deps.replyDm).toHaveBeenCalledWith(SHARE, "d1", "hi back");
      expect(deps.refreshDms).toHaveBeenCalledTimes(1);
    });

    it("validates input", async () => {
      const { byName, deps } = setup();
      expect((await byName.send_dm_reply.execute({ text: "a" })).error).toMatch(/conversation_id is required/);
      expect((await byName.send_dm_reply.execute({ conversation_id: "d1", text: "" })).error).toMatch(/text is required/);
      expect((await byName.send_dm_reply.execute({ conversation_id: "d1", text: "a".repeat(10001) })).error)
        .toMatch(/maximum is 10000/);
      expect(deps.replyDm).not.toHaveBeenCalled();
    });

    it("reports a dry run", async () => {
      const { byName } = setup({ replyDm: vi.fn(async () => ({ ok: true, dry_run: true })) });
      expect(await byName.send_dm_reply.execute(valid.send_dm_reply)).toEqual({
        ok: true,
        dry_run: true,
        conversation_id: "d1",
        event_id: null,
      });
    });
  });

  describe("mark_dm_read", () => {
    it("marks an unread conversation up to its latest event and refreshes", async () => {
      const { byName, deps } = setup();
      expect(await byName.mark_dm_read.execute({ conversation_id: "d1" })).toEqual({
        ok: true,
        conversation_id: "d1",
        marked: true,
      });
      expect(deps.markDmRead).toHaveBeenCalledWith(OWNER, "d1", "e1");
      expect(deps.refreshDms).toHaveBeenCalledTimes(1);
    });

    it("does nothing for a read conversation, an unknown one, or a dry run", async () => {
      const { byName, deps } = setup();
      expect(await byName.mark_dm_read.execute({ conversation_id: "d2" })).toMatchObject({ already_read: true, marked: false });
      expect((await byName.mark_dm_read.execute({ conversation_id: "zz" })).error).toMatch(/No conversation/);
      expect((await byName.mark_dm_read.execute({})).error).toMatch(/conversation_id is required/);
      deps.listDms.mockResolvedValueOnce({ ok: true, dry_run: true, conversations: [] });
      expect(await byName.mark_dm_read.execute({ conversation_id: "d1" })).toMatchObject({ dry_run: true, marked: false });
      expect(deps.markDmRead).not.toHaveBeenCalled();
    });

    it("stops when the session changes between the list and the mark", async () => {
      const { byName, deps, state } = setup();
      deps.listDms.mockImplementation(async () => {
        state.session = SHARE; // switched to a share link after the list
        return { ok: true, conversations };
      });
      expect(await byName.mark_dm_read.execute({ conversation_id: "d1" })).toEqual({ error: SESSION_CHANGED });
      expect(deps.markDmRead).not.toHaveBeenCalled();
    });

    it("explains a failed list", async () => {
      const { byName } = setup({ listDms: vi.fn(async () => ({ ok: false, error: "boom" })) });
      expect((await byName.mark_dm_read.execute({ conversation_id: "d1" })).error).toMatch(/read the DM list: boom/);
    });
  });

  describe("revoke_share_link", () => {
    it("revokes as the owner and updates the share card", async () => {
      const { byName, deps } = setup();
      expect(await byName.revoke_share_link.execute({})).toEqual({ ok: true, revoked: true });
      expect(deps.revokeShare).toHaveBeenCalledWith(OWNER);
      expect(deps.showShareRevoked).toHaveBeenCalledTimes(1);
    });

    it("is refused for a share-link visitor", async () => {
      const { byName, deps } = setup({ session: SHARE });
      expect((await byName.revoke_share_link.execute({})).error).toMatch(/Only the signed-in owner/);
      expect(deps.revokeShare).not.toHaveBeenCalled();
    });

    it("does not update the card when the backend refuses", async () => {
      const { byName, deps } = setup({ revokeShare: vi.fn(async () => ({ ok: false, error: "nope" })) });
      expect((await byName.revoke_share_link.execute({})).error).toMatch(/nope/);
      expect(deps.showShareRevoked).not.toHaveBeenCalled();
    });
  });

  it("a failing screen refresh does not turn a successful write into an error", async () => {
    const { byName } = setup({ refreshDms: () => { throw new Error("render"); } });
    expect((await byName.send_dm_reply.execute(valid.send_dm_reply)).ok).toBe(true);
  });
});
