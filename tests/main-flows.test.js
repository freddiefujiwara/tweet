import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Runtime flows through main.js in jsdom: posting, the comment and
// DM inboxes, and what the page does when the backend says the
// session is dead. All data is dummy; fetch is a local router.
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");

const json = (data) => ({ ok: true, json: async () => data, text: async () => JSON.stringify(data) });

async function until(fn, timeoutMs = 4000) {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error("timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 10));
  }
}

// handlers: { action_or_post: (body) => response data | Error }
async function boot(handlers, { saved = true, hash = "" } = {}) {
  vi.resetModules();
  document.documentElement.innerHTML = html
    .replace(/<script[\s\S]*?<\/script>/g, "")
    .replace(/<!doctype html>/i, "");
  localStorage.clear();
  sessionStorage.clear();
  if (saved) {
    localStorage.setItem("tweet-session-token", "saved-session");
    localStorage.setItem("tweet-session-email", "owner@example.com");
  }
  window.location.hash = hash;
  const calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      const key = body.action || "post";
      const h = handlers[key] ?? (() => ({ ok: true, comments: [], conversations: [] }));
      const out = h(body);
      if (out instanceof Error) throw out;
      return json(out);
    }),
  );
  await import("../src/main.js");
  window.dispatchEvent(new Event("load"));
  return calls;
}

const $ = (id) => document.getElementById(id);

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("posting", () => {
  it("enables the button only with text, posts with the session token, then clears the box", async () => {
    const calls = await boot({ post: () => ({ ok: true, url: "https://x.com/i/status/1", verifiedText: "hello" }) });
    await until(() => $("composer").hidden === false);
    expect($("post").disabled).toBe(true);
    $("text").value = "hello";
    $("text").dispatchEvent(new Event("input"));
    expect($("post").disabled).toBe(false);
    $("post").click();
    await until(() => $("status").textContent.includes("投稿しました"));
    const sent = calls.find((c) => c.text === "hello");
    expect(sent.session_token).toBe("saved-session");
    expect($("status").textContent).toContain("確認済みの本文：hello");
    expect($("status").querySelector("a").getAttribute("href")).toBe("https://x.com/i/status/1");
    expect($("text").value).toBe("");
  });

  it("says the post could not be verified when verifiedText is missing", async () => {
    await boot({ post: () => ({ ok: true, url: "https://x.com/i/status/2" }) });
    await until(() => $("composer").hidden === false);
    $("text").value = "hi";
    $("text").dispatchEvent(new Event("input"));
    $("post").click();
    await until(() => $("status").textContent.includes("投稿しました"));
    expect($("status").textContent).toContain("リンク先でご確認ください");
  });

  it("shows the backend error and lets the user retry", async () => {
    await boot({ post: () => ({ ok: false, error: "rate_limited" }) });
    await until(() => $("composer").hidden === false);
    $("text").value = "hi";
    $("text").dispatchEvent(new Event("input"));
    $("post").click();
    await until(() => $("status").textContent.includes("失敗しました"));
    expect($("status").textContent).toContain("rate_limited");
    expect($("post").disabled).toBe(false);
    expect($("text").value).toBe("hi");
  });

  it("shows a network failure without losing the text", async () => {
    await boot({ post: () => new Error("offline") });
    await until(() => $("composer").hidden === false);
    $("text").value = "hi";
    $("text").dispatchEvent(new Event("input"));
    $("post").click();
    await until(() => $("status").textContent.includes("通信に失敗しました"));
    expect($("text").value).toBe("hi");
  });
});

describe("theme toggle", () => {
  it("persists the chosen theme", async () => {
    await boot({});
    await until(() => $("composer").hidden === false);
    const before = document.documentElement.getAttribute("data-theme");
    $("theme-toggle").click();
    const after = document.documentElement.getAttribute("data-theme");
    expect(after).not.toBe(before);
    $("theme-toggle").click();
    expect(document.documentElement.getAttribute("data-theme")).toBe(before);
  });
});

describe("comment inbox", () => {
  const comment = (id, text, at) => ({ id, text, created_at: at, author: { name: "A", username: "a" } });

  it("renders comments newest first and hides the empty note", async () => {
    await boot({
      list_comments: () => ({
        ok: true,
        comments: [comment("1", "old one", "2026-01-01T00:00:00Z"), comment("2", "new one", "2026-02-01T00:00:00Z")],
      }),
    });
    await until(() => $("inbox-list").children.length === 2);
    expect($("inbox-list").textContent.indexOf("new one")).toBeLessThan($("inbox-list").textContent.indexOf("old one"));
    expect($("inbox-empty").hidden).toBe(true);
  });

  it("shows the empty note when there are no comments", async () => {
    await boot({ list_comments: () => ({ ok: true, comments: [] }) });
    await until(() => $("inbox-empty").hidden === false);
  });

  it("shows dry-run and backend notes", async () => {
    await boot({ list_comments: () => ({ ok: true, dry_run: true, note: "backend note", comments: [] }) });
    await until(() => $("inbox-note").hidden === false);
    expect($("inbox-note").textContent).toContain("ステージングではコメントを取得しません");
    expect($("inbox-note").textContent).toContain("backend note");
    expect($("inbox-empty").hidden).toBe(true);
  });

  it("shows an error for a failed list, and a network error", async () => {
    await boot({ list_comments: () => ({ ok: false, error: "boom" }) });
    await until(() => $("inbox-status").textContent.includes("取得に失敗しました：boom"));
    expect($("inbox-refresh").disabled).toBe(false);
    await boot({ list_comments: () => new Error("offline") });
    await until(() => $("inbox-status").textContent.includes("通信に失敗しました"));
  });

  it("refresh button reloads the list", async () => {
    const calls = await boot({ list_comments: () => ({ ok: true, comments: [] }) });
    const count = () => calls.filter((c) => c.action === "list_comments").length;
    await until(() => count() >= 1);
    await until(() => $("inbox-refresh").disabled === false);
    const before = count();
    $("inbox-refresh").click();
    await until(() => count() === before + 1);
  });
});

describe("DM inbox", () => {
  it("shows an error for a failed list and for a network failure", async () => {
    await boot({ list_dms: () => ({ ok: false, error: "nope" }) });
    await until(() => $("dm-status").textContent.includes("取得に失敗しました：nope"));
    await boot({ list_dms: () => new Error("offline") });
    await until(() => $("dm-status").textContent.includes("通信に失敗しました"));
  });

  it("shows the empty note and dry-run note", async () => {
    await boot({ list_dms: () => ({ ok: true, conversations: [] }) });
    await until(() => $("dm-empty").hidden === false);
    await boot({ list_dms: () => ({ ok: true, dry_run: true, conversations: [] }) });
    await until(() => $("dm-note").hidden === false);
    expect($("dm-empty").hidden).toBe(true);
  });
});

describe("dead session", () => {
  it("returns to the sign-in gate and clears the saved session when the backend says unauthorized", async () => {
    await boot({ list_comments: () => ({ ok: false, error: "unauthorized" }), list_dms: () => ({ ok: false, error: "unauthorized" }) });
    await until(() => $("gate").hidden === false);
    expect($("composer").hidden).toBe(true);
    expect(localStorage.getItem("tweet-session-token")).toBeNull();
    expect($("gate-error").textContent.length).toBeGreaterThan(0);
  });
});

describe("share link mode", () => {
  it("shows the expired screen for a link the backend rejects", async () => {
    await boot({ validate_share: () => ({ ok: false }) }, { saved: false, hash: "#share=abc" });
    await until(() => $("share-expired").hidden === false);
    expect($("composer").hidden).toBe(true);
  });

  it("posts with the share token for a live link", async () => {
    const calls = await boot(
      {
        validate_share: () => ({ ok: true, _share: { expires_at: new Date(Date.now() + 3600e3).toISOString() } }),
        post: () => ({ ok: true, url: "https://x.com/i/status/3", verifiedText: "via share" }),
      },
      { saved: false, hash: "#share=abc" },
    );
    await until(() => $("composer").hidden === false);
    $("text").value = "via share";
    $("text").dispatchEvent(new Event("input"));
    $("post").click();
    await until(() => $("status").textContent.includes("投稿しました"));
    expect(calls.find((c) => c.text === "via share").share_token).toBe("abc");
  });
});
