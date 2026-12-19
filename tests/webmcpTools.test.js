import { describe, it, expect, vi } from "vitest";
import { buildTweetTools, clampLimit, trimText } from "../src/webmcpTools.js";
import { registerWebMcpTools } from "../src/webmcp.js";

const comments = [
  {
    comment_id: "c1",
    author_name: "Alice",
    author_username: "alice",
    text: "older",
    created_at: "2026-12-01T00:00:00Z",
    status: "replied",
    kind: "reply",
    in_reply_to_tweet_id: "t1",
  },
  {
    comment_id: "c2",
    author_name: "Bob",
    author_username: "bob",
    text: "newer",
    created_at: "2026-12-02T00:00:00Z",
    status: "new",
    kind: "quote",
  },
];

const conversations = [
  {
    conversation_id: "d1",
    participants: [{ name: "Carol", username: "carol" }],
    unread: true,
    needs_reply: true,
    latest_event: { text: "hi\nthere", created_at: "2026-12-03T00:00:00Z" },
    messages: [
      { event_id: "e1", sender_name: "Carol", sender_username: "carol", text: "hi", created_at: "2026-12-03T00:00:00Z" },
      { event_id: "e2", is_mine: true, text: "hello", created_at: "2026-12-03T00:01:00Z" },
    ],
  },
  {
    conversation_id: "d2",
    participants: [],
    latest_event: { text: "old", created_at: "2026-11-01T00:00:00Z" },
    messages: [],
  },
];

function tools({ ready = true, commentsRes, dmsRes } = {}) {
  const listComments = vi.fn(async () => commentsRes ?? { ok: true, comments });
  const listDms = vi.fn(async () => dmsRes ?? { ok: true, conversations });
  const list = buildTweetTools({ isReady: () => ready, listComments, listDms });
  return { list, listComments, listDms, byName: Object.fromEntries(list.map((t) => [t.name, t])) };
}

describe("tweet WebMCP tools", () => {
  it("are all read-only, snake_case, with an object input schema", () => {
    const { list } = tools();
    expect(list.map((t) => t.name)).toEqual([
      "list_comments",
      "list_dm_conversations",
      "get_dm_conversation",
      "check_post_length",
    ]);
    for (const t of list) {
      expect(t.name).toMatch(/^[a-z_]+$/);
      expect(t.annotations.readOnlyHint).toBe(true);
      expect(t.inputSchema.type).toBe("object");
    }
    // Tools that return text written by other people say so.
    for (const name of ["list_comments", "list_dm_conversations", "get_dm_conversation"]) {
      expect(list.find((t) => t.name === name).annotations.untrustedContentHint).toBe(true);
    }
  });

  it("register all tools with a fake model context", () => {
    const names = [];
    const { list } = tools();
    registerWebMcpTools(list, { scope: { document: { modelContext: { registerTool: (t) => names.push(t.name) } } } });
    expect(names).toEqual(list.map((t) => t.name));
  });

  it("list_comments returns newest first, filters by status and limits", async () => {
    const { byName, listComments } = tools();
    const all = await byName.list_comments.execute({});
    expect(listComments).toHaveBeenCalledTimes(1);
    expect(all.total).toBe(2);
    expect(all.comments[0]).toEqual({
      comment_id: "c2",
      author: "Bob（@bob）",
      text: "newer",
      created_at: "2026-12-02T00:00:00Z",
      kind: "quote",
      replied: false,
      url: "https://x.com/bob/status/c2",
      in_reply_to_url: null,
    });
    expect(all.comments[1].in_reply_to_url).toBe("https://x.com/i/status/t1");
    expect((await byName.list_comments.execute({ status: "unreplied" })).comments.map((c) => c.comment_id)).toEqual(["c2"]);
    expect((await byName.list_comments.execute({ status: "replied" })).comments.map((c) => c.comment_id)).toEqual(["c1"]);
    expect((await byName.list_comments.execute({ limit: 1 })).comments).toHaveLength(1);
  });

  it("list_comments passes the staging dry-run flag through", async () => {
    const { byName } = tools({ commentsRes: { ok: true, dry_run: true, comments: [] } });
    expect(await byName.list_comments.execute({})).toEqual({ dry_run: true, total: 0, comments: [] });
  });

  it("list_dm_conversations returns summaries and filters", async () => {
    const { byName } = tools();
    const out = await byName.list_dm_conversations.execute({});
    expect(out.total).toBe(2);
    expect(out.conversations[0]).toEqual({
      conversation_id: "d1",
      participants: "Carol（@carol）",
      preview: "hi there",
      latest_at: "2026-12-03T00:00:00Z",
      unread: true,
      needs_reply: true,
      message_count: 2,
    });
    expect((await byName.list_dm_conversations.execute({ only_unread: true })).total).toBe(1);
    expect((await byName.list_dm_conversations.execute({ only_needs_reply: true })).total).toBe(1);
  });

  it("get_dm_conversation returns the latest messages of one conversation", async () => {
    const { byName } = tools();
    const out = await byName.get_dm_conversation.execute({ conversation_id: "d1", limit: 1 });
    expect(out).toEqual({
      conversation_id: "d1",
      participants: "Carol（@carol）",
      unread: true,
      needs_reply: true,
      total_messages: 2,
      messages: [{ from: "自分", is_mine: true, text: "hello", created_at: "2026-12-03T00:01:00Z" }],
    });
    expect((await byName.get_dm_conversation.execute({ conversation_id: "nope" })).error).toMatch(/No conversation/);
    expect((await byName.get_dm_conversation.execute({})).error).toMatch(/required/);
  });

  it("check_post_length counts code points against 280", async () => {
    const { byName } = tools({ ready: false });
    expect(await byName.check_post_length.execute({ text: "あいう" })).toEqual({
      length: 3,
      max: 280,
      remaining: 277,
      fits: true,
    });
    expect((await byName.check_post_length.execute({ text: "x".repeat(281) })).fits).toBe(false);
    expect((await byName.check_post_length.execute({})).fits).toBe(false);
  });

  it("return { error } when not signed in, on backend errors and on network errors", async () => {
    const notReady = tools({ ready: false });
    expect((await notReady.byName.list_comments.execute({})).error).toMatch(/Not signed in/);
    expect((await notReady.byName.list_dm_conversations.execute({})).error).toMatch(/Not signed in/);
    expect((await notReady.byName.get_dm_conversation.execute({ conversation_id: "d1" })).error).toMatch(/Not signed in/);
    expect(notReady.listComments).not.toHaveBeenCalled();
    expect(notReady.listDms).not.toHaveBeenCalled();

    const backend = tools({ commentsRes: { ok: false, error: "unauthorized" }, dmsRes: null });
    expect((await backend.byName.list_comments.execute({})).error).toMatch(/unauthorized/);

    const broken = buildTweetTools({
      isReady: () => true,
      listComments: async () => null,
      listDms: async () => {
        throw new Error("offline");
      },
    });
    expect((await broken[0].execute({})).error).toMatch(/unknown error/);
    expect((await broken[1].execute({})).error).toMatch(/offline/);
    const thrownString = buildTweetTools({ isReady: () => true, listComments: async () => { throw "bad"; }, listDms: vi.fn() });
    expect((await thrownString[0].execute()).error).toMatch(/bad/);
  });

  it("trimText and clampLimit keep outputs compact", () => {
    expect(trimText("abc", 2)).toBe("ab…");
    expect(trimText(null)).toBe("");
    expect(trimText("x".repeat(600)).length).toBe(501);
    expect(clampLimit(undefined)).toBe(20);
    expect(clampLimit(0)).toBe(1);
    expect(clampLimit(1000)).toBe(100);
  });
});
