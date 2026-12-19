import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The WebMCP write tools as main.js wires them: which session they act
// as, when they refuse, and what they refresh on screen. fetch is a
// local router with dummy data; nothing reaches a real backend.
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const json = (data) => ({ ok: true, json: async () => data });

async function until(fn, timeoutMs = 4000) {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error("timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const conversations = [
  {
    conversation_id: "d1",
    participants: [{ name: "Carol", username: "carol" }],
    unread: true,
    messages: [{ event_id: "e1", text: "hi", created_at: "2026-12-03T00:00:00Z" }],
  },
];
const comments = [{ comment_id: "c1", author_username: "bob", text: "nice", created_at: "2026-12-02T00:00:00Z" }];

async function boot(handlers = {}, { saved = true, hash = "" } = {}) {
  vi.resetModules();
  document.documentElement.innerHTML = html
    .replace(/<script[\s\S]*?<\/script>/g, "")
    .replace(/<!doctype html>/i, "");
  localStorage.clear();
  if (saved) localStorage.setItem("tweet-session-token", "saved-session");
  window.location.hash = hash;
  const calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      const key = body.action || "post";
      const h = handlers[key] ?? (() => ({ ok: true, comments, conversations }));
      return json(h(body));
    }),
  );
  const tools = {};
  document.modelContext = { registerTool: (t) => { tools[t.name] = t; } };
  await import("../src/main.js");
  window.dispatchEvent(new Event("load"));
  return { calls, tools };
}

const $ = (id) => document.getElementById(id);

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  delete document.modelContext;
  window.location.hash = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("WebMCP write tools in the page", () => {
  it("post with the owner session saved on this device", async () => {
    const { calls, tools } = await boot({ post: () => ({ ok: true, url: "https://x.com/i/status/9", verifiedText: "hi" }) });
    await until(() => $("composer").hidden === false);
    $("text").value = "draft being typed";
    const out = await tools.post_to_x.execute({ text: "hi" });
    expect(out).toMatchObject({ ok: true, url: "https://x.com/i/status/9" });
    expect(calls.find((c) => !c.action)).toMatchObject({ session_token: "saved-session", text: "hi" });
    expect(JSON.stringify(out)).not.toContain("saved-session");
    // The composer the user is typing in is left alone.
    expect($("text").value).toBe("draft being typed");
  });

  it("refuse when the saved session was cleared or replaced on this device", async () => {
    const { calls, tools } = await boot();
    await until(() => $("composer").hidden === false);
    localStorage.setItem("tweet-session-token", "another-session");
    const before = calls.length;
    expect((await tools.post_to_x.execute({ text: "hi" })).error).toMatch(/Not signed in/);
    localStorage.removeItem("tweet-session-token");
    expect((await tools.send_dm_reply.execute({ conversation_id: "d1", text: "x" })).error).toMatch(/Not signed in/);
    expect(calls.length).toBe(before);
  });

  it("refuse after logout", async () => {
    const { tools } = await boot();
    await until(() => $("composer").hidden === false);
    $("logout").click();
    expect((await tools.reply_to_comment.execute({ comment_id: "c1", text: "x" })).error).toMatch(/Not signed in/);
  });

  it("use a live share link, and stop when the address switches to another link", async () => {
    const expires = new Date(Date.now() + 3600e3).toISOString();
    const { calls, tools } = await boot(
      { validate_share: () => ({ ok: true, _share: { expires_at: expires } }) },
      { saved: false, hash: "#share=abc" },
    );
    await until(() => $("composer").hidden === false);
    expect((await tools.send_dm_reply.execute({ conversation_id: "d1", text: "yo" })).ok).toBe(true);
    expect(calls.find((c) => c.action === "reply_dm")).toMatchObject({ share_token: "abc", text: "yo" });
    // Share visitors cannot revoke the link.
    expect((await tools.revoke_share_link.execute({})).error).toMatch(/Only the signed-in owner/);
    window.location.hash = "#share=other";
    expect((await tools.post_to_x.execute({ text: "hi" })).error).toMatch(/Not signed in/);
    expect(calls.some((c) => !c.action)).toBe(false);
  });

  it("refuse an expired share link", async () => {
    const soon = new Date(Date.now() + 50).toISOString();
    const { tools } = await boot(
      { validate_share: () => ({ ok: true, _share: { expires_at: soon } }) },
      { saved: false, hash: "#share=abc" },
    );
    await until(() => $("composer").hidden === false);
    await new Promise((r) => setTimeout(r, 1100));
    expect((await tools.post_to_x.execute({ text: "hi" })).error).toMatch(/Not signed in/);
  });

  it("do not return or refresh when the user signs out during the request", async () => {
    let release;
    const { calls, tools } = await boot({
      reply_comment: () => ({ ok: true, url: "https://x.com/i/status/5" }),
    });
    await until(() => $("composer").hidden === false && $("inbox-list").children.length === 1);
    const fetchMock = globalThis.fetch;
    const inner = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (url, init) => {
      if (JSON.parse(init.body).action === "reply_comment") {
        await new Promise((r) => { release = r; });
      }
      return inner(url, init);
    });
    const pending = tools.reply_to_comment.execute({ comment_id: "c1", text: "thanks" });
    await until(() => typeof release === "function");
    $("logout").click();
    const listsBefore = calls.filter((c) => c.action === "list_comments").length;
    release();
    expect(await pending).toEqual({ error: expect.stringMatching(/session changed or ended/) });
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.filter((c) => c.action === "list_comments").length).toBe(listsBefore);
  });

  it("refresh the comment inbox after a reply, but not while a reply is being typed", async () => {
    const { calls, tools } = await boot({ reply_comment: () => ({ ok: true }) });
    await until(() => $("inbox-list").children.length === 1);
    const count = () => calls.filter((c) => c.action === "list_comments").length;
    let before = count();
    await tools.reply_to_comment.execute({ comment_id: "c1", text: "a" });
    await until(() => count() > before);
    await new Promise((r) => setTimeout(r, 50));
    await until(() => $("inbox-list").children.length === 1);
    $("inbox-list").querySelector("textarea").value = "half-written";
    before = count();
    await tools.reply_to_comment.execute({ comment_id: "c1", text: "b" });
    await new Promise((r) => setTimeout(r, 20));
    expect(count()).toBe(before);
    expect($("inbox-list").querySelector("textarea").value).toBe("half-written");
  });

  it("mark a DM read with its latest event, and revoke the share link from the owner card", async () => {
    const { calls, tools } = await boot({ revoke_share: () => ({ ok: true }) });
    await until(() => $("composer").hidden === false);
    expect(await tools.mark_dm_read.execute({ conversation_id: "d1" })).toEqual({
      ok: true,
      conversation_id: "d1",
      marked: true,
    });
    expect(calls.find((c) => c.action === "mark_dm_read")).toMatchObject({
      session_token: "saved-session",
      conversation_id: "d1",
      event_id: "e1",
    });
    $("share-issued").hidden = false;
    $("share-url").value = "https://example.invalid/#share=old";
    expect(await tools.revoke_share_link.execute({})).toEqual({ ok: true, revoked: true });
    expect($("share-issued").hidden).toBe(true);
    expect($("share-url").value).toBe("");
  });
});
