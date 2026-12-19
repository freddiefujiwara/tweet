import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Booting the page registers the WebMCP tools once, and they read
// through the page's own signed-in list calls.
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");

describe("boot WebMCP registration", () => {
  it("registers the read and write tools at startup and uses the saved session", async () => {
    document.documentElement.innerHTML = html
      .replace(/<script[\s\S]*?<\/script>/g, "")
      .replace(/<!doctype html>/i, "");
    localStorage.clear();
    const registered = [];
    document.modelContext = { registerTool: (tool) => registered.push(tool) };
    const fetchMock = vi.fn(async () => ({ json: async () => ({ ok: true, comments: [], conversations: [] }) }));
    vi.stubGlobal("fetch", fetchMock);

    await import("../src/main.js");
    expect(registered.map((t) => t.name)).toEqual([
      "list_comments",
      "list_dm_conversations",
      "get_dm_conversation",
      "check_post_length",
      "post_to_x",
      "reply_to_comment",
      "send_dm_reply",
      "mark_dm_read",
      "revoke_share_link",
    ]);
    expect((await registered[0].execute({})).error).toMatch(/Not signed in/);

    localStorage.setItem("tweet-session-token", "saved-session");
    window.dispatchEvent(new Event("load"));
    fetchMock.mockClear();
    expect(await registered[0].execute({})).toEqual({ total: 0, comments: [] });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      action: "list_comments",
      session_token: "saved-session",
    });
    fetchMock.mockClear();
    expect(await registered[1].execute({})).toEqual({ total: 0, conversations: [] });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ action: "list_dms" });
    delete document.modelContext;
  });
});
