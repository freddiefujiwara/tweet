// WebMCP write tools for the X posting page: the writes the signed-in
// screen can do (post, reply to a comment, reply to a DM, mark a DM as
// read, revoke the share link), as tools an AI agent in the browser can
// call.
//
// They work only while the page is signed in with its existing login:
// the owner's session saved on this device, or the share link the page
// was opened with. They never see or return a token or a share URL;
// main.js hands them an opaque session and the page's own API calls.
//
// Right before every request, and again after it answers (before a
// result is returned or the screen is refreshed), each call checks that
// the session is still the same one: still saved on this device (owner)
// or still the link in the address bar and not expired (share link).
// If it changed (sign-out, another share link, expiry), the call stops
// with an error and does not touch the screen.
import { countText, MAX_LENGTH } from "./composer.js";
import { normalizeConversations, DM_MAX_LENGTH } from "./dms.js";
import { MAX_MEDIA, MAX_MEDIA_BYTES, MEDIA_TYPES } from "./media.js";

export const NOT_SIGNED_IN =
  "Not signed in, or the session has ended. Sign in on the page (or open a share link) first.";
export const SESSION_CHANGED =
  "The session changed or ended while this was running (sign-out, another share link, or expiry). Nothing more was done; sign in on the page again.";
const SESSION_EXPIRED =
  "The session has expired or the share link was revoked. Sign in on the page again.";

class SessionChanged extends Error {}

function sameSession(a, b) {
  return Boolean(a && b && a.kind === b.kind && a.token === b.token);
}

function text(value) {
  return typeof value === "string" ? value : "";
}

function id(value) {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return text(value).trim();
}

// Base64 image items for a post: [{ data, type }], same limits as the
// page's file picker (media.js). Returns { media } or { error }.
export function validateImages(images) {
  if (images === undefined || images === null) return { media: [] };
  if (!Array.isArray(images)) return { error: "images must be an array of { data, type }." };
  if (images.length > MAX_MEDIA) return { error: `At most ${MAX_MEDIA} images.` };
  const media = [];
  for (const [i, image] of images.entries()) {
    const type = text(image && image.type);
    if (!MEDIA_TYPES.includes(type)) {
      return { error: `images[${i}].type must be one of ${MEDIA_TYPES.join(", ")}.` };
    }
    let data = text(image && image.data).trim();
    const comma = data.startsWith("data:") ? data.indexOf(",") : -1;
    if (comma >= 0) data = data.slice(comma + 1);
    data = data.replace(/\s+/g, "");
    if (!data || !/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4 !== 0) {
      return { error: `images[${i}].data must be base64 image data.` };
    }
    const bytes = (data.length / 4) * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
    if (bytes > MAX_MEDIA_BYTES) return { error: `images[${i}] is larger than 5 MB.` };
    media.push({ data, type });
  }
  return { media };
}

/**
 * Build the page's WebMCP write tools.
 * @param {object} deps
 * @param {() => ({kind: "owner"|"share", token: string}|null)} deps.currentSession
 *   the page's session if it is still valid on this device, else null
 * @param {(session, text, media) => Promise<object>} deps.post
 * @param {(session, commentId, text, asQuote) => Promise<object>} deps.replyComment
 * @param {(session) => Promise<object>} deps.listDms
 * @param {(session, conversationId, eventId) => Promise<object>} deps.markDmRead
 * @param {(session, conversationId, text) => Promise<object>} deps.replyDm
 * @param {(session) => Promise<object>} deps.revokeShare  owner only
 * @param {() => void} [deps.refreshComments]  reload the comment inbox
 * @param {() => void} [deps.refreshDms]  reload the DM inbox
 * @param {() => void} [deps.showShareRevoked]  update the share card
 */
export function buildTweetWriteTools({
  currentSession,
  post,
  replyComment,
  listDms,
  markDmRead,
  replyDm,
  revokeShare,
  refreshComments = () => {},
  refreshDms = () => {},
  showShareRevoked = () => {},
}) {
  const stillCurrent = (session) => sameSession(currentSession(), session);

  // One backend call: check the session right before it, and again
  // once it answers, before anything is returned or shown.
  async function call(session, request) {
    if (!stillCurrent(session)) throw new SessionChanged();
    const data = await request();
    if (!stillCurrent(session)) throw new SessionChanged();
    return data;
  }

  function failure(err, what) {
    if (err instanceof SessionChanged) return { error: SESSION_CHANGED };
    return { error: `Could not ${what}: ${(err && err.message) || String(err)}` };
  }

  function backendError(data, what) {
    if (data && data.error === "unauthorized") return { error: SESSION_EXPIRED };
    return { error: `Could not ${what}: ${(data && data.error) || "unknown error"}` };
  }

  // After a successful write, refresh the screen the way the screen
  // does, but only while the session is still the same one.
  function refresh(session, fn) {
    if (!stillCurrent(session)) return;
    try {
      fn();
    } catch {
      // The write already succeeded; a failed refresh is not an error.
    }
  }

  const start = () => currentSession() || null;
  const dryRun = (data) => (data && data.dry_run ? { dry_run: true } : {});

  return [
    {
      name: "post_to_x",
      description:
        `Post to X as @freddiefujiwara (the signed-in owner, or via the share link the page was opened with). ` +
        `This posts publicly: everyone on X can see it, and it cannot be undone from this page (delete it on X). ` +
        `Text is 1-${MAX_LENGTH} characters (the page's count). Optional images as base64. If the backend dry-runs, it reports dry_run.`,
      inputSchema: {
        type: "object",
        properties: {
          text: { type: "string", description: `The post text, 1-${MAX_LENGTH} characters.` },
          images: {
            type: "array",
            maxItems: MAX_MEDIA,
            description: `Optional images to attach (up to ${MAX_MEDIA}, 5 MB each).`,
            items: {
              type: "object",
              properties: {
                data: { type: "string", description: "Base64 image data (a data: URL is also accepted)." },
                type: { type: "string", enum: MEDIA_TYPES },
              },
              required: ["data", "type"],
            },
          },
        },
        required: ["text"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
      async execute(input = {}) {
        const session = start();
        if (!session) return { error: NOT_SIGNED_IN };
        const body = text(input.text);
        const length = countText(body);
        if (!body.trim()) return { error: "text is required." };
        if (length > MAX_LENGTH) return { error: `text is ${length} characters; the maximum is ${MAX_LENGTH}.` };
        const { media, error } = validateImages(input.images);
        if (error) return { error };
        try {
          const data = await call(session, () => post(session, body, media));
          if (!data || !data.ok) return backendError(data, "post");
          return {
            ok: true,
            ...dryRun(data),
            url: data.url || null,
            verified_text: data.verifiedText ?? null,
            images: media.length,
          };
        } catch (err) {
          return failure(err, "post");
        }
      },
    },
    {
      name: "reply_to_comment",
      description:
        "Reply to a comment (a reply, mention or quote from list_comments) as @freddiefujiwara, or quote-repost it with as_quote: true. " +
        `This posts publicly on X and cannot be undone from this page. Text is 1-${MAX_LENGTH} characters. If the backend dry-runs, it reports dry_run.`,
      inputSchema: {
        type: "object",
        properties: {
          comment_id: { type: "string", description: "comment_id from list_comments." },
          text: { type: "string", description: `The reply text, 1-${MAX_LENGTH} characters.` },
          as_quote: { type: "boolean", default: false, description: "Quote-repost the comment instead of replying." },
        },
        required: ["comment_id", "text"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
      async execute(input = {}) {
        const session = start();
        if (!session) return { error: NOT_SIGNED_IN };
        const commentId = id(input.comment_id);
        if (!commentId) return { error: "comment_id is required." };
        const body = text(input.text);
        const length = countText(body);
        if (!body.trim()) return { error: "text is required." };
        if (length > MAX_LENGTH) return { error: `text is ${length} characters; the maximum is ${MAX_LENGTH}.` };
        if (input.as_quote !== undefined && typeof input.as_quote !== "boolean") {
          return { error: "as_quote must be true or false." };
        }
        const asQuote = input.as_quote === true;
        try {
          const data = await call(session, () => replyComment(session, commentId, body, asQuote));
          if (!data || !data.ok) return backendError(data, asQuote ? "quote the comment" : "reply to the comment");
          refresh(session, refreshComments);
          return {
            ok: true,
            ...dryRun(data),
            comment_id: commentId,
            as_quote: asQuote,
            url: data.url || null,
            verified_text: data.verifiedText ?? null,
          };
        } catch (err) {
          return failure(err, asQuote ? "quote the comment" : "reply to the comment");
        }
      },
    },
    {
      name: "send_dm_reply",
      description:
        "Send a direct message in an existing X DM conversation as @freddiefujiwara. " +
        `This sends a message the other people in the conversation will read, and it cannot be unsent from this page. Text is 1-${DM_MAX_LENGTH} characters. On staging nothing is sent (dry_run).`,
      inputSchema: {
        type: "object",
        properties: {
          conversation_id: { type: "string", description: "conversation_id from list_dm_conversations." },
          text: { type: "string", description: `The message, 1-${DM_MAX_LENGTH} characters.` },
        },
        required: ["conversation_id", "text"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
      async execute(input = {}) {
        const session = start();
        if (!session) return { error: NOT_SIGNED_IN };
        const conversationId = id(input.conversation_id);
        if (!conversationId) return { error: "conversation_id is required." };
        const body = text(input.text);
        const length = countText(body);
        if (!body.trim()) return { error: "text is required." };
        if (length > DM_MAX_LENGTH) return { error: `text is ${length} characters; the maximum is ${DM_MAX_LENGTH}.` };
        try {
          const data = await call(session, () => replyDm(session, conversationId, body));
          if (!data || !data.ok) return backendError(data, "send the DM");
          refresh(session, refreshDms);
          return {
            ok: true,
            ...dryRun(data),
            conversation_id: String(data.conversation_id ?? conversationId),
            event_id: data.event_id != null ? String(data.event_id) : null,
          };
        } catch (err) {
          return failure(err, "send the DM");
        }
      },
    },
    {
      name: "mark_dm_read",
      description:
        "Mark an unread X DM conversation as read up to its latest message, the same as opening it on the page. " +
        "The other people in the conversation may see that it was read, and it cannot be marked unread again from this page. On staging nothing is marked (dry_run).",
      inputSchema: {
        type: "object",
        properties: {
          conversation_id: { type: "string", description: "conversation_id from list_dm_conversations." },
        },
        required: ["conversation_id"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
      async execute(input = {}) {
        const session = start();
        if (!session) return { error: NOT_SIGNED_IN };
        const conversationId = id(input.conversation_id);
        if (!conversationId) return { error: "conversation_id is required." };
        try {
          const list = await call(session, () => listDms(session));
          if (!list || !list.ok) return backendError(list, "read the DM list");
          // Like the page: never mark while the backend is dry-running.
          if (list.dry_run) return { ok: true, dry_run: true, conversation_id: conversationId, marked: false };
          const view = normalizeConversations(list.conversations).find(
            (v) => String(v.conversationId) === conversationId,
          );
          if (!view) return { error: `No conversation with id ${conversationId}.` };
          if (!view.unread) return { ok: true, conversation_id: conversationId, marked: false, already_read: true };
          if (!view.latestEventId) return { error: "This conversation has no message to mark as read." };
          const data = await call(session, () => markDmRead(session, conversationId, view.latestEventId));
          if (!data || !data.ok) return backendError(data, "mark the conversation as read");
          refresh(session, refreshDms);
          return { ok: true, conversation_id: conversationId, marked: true };
        } catch (err) {
          return failure(err, "mark the conversation as read");
        }
      },
    },
    {
      name: "revoke_share_link",
      description:
        "Revoke the temporary share link (the page's 「リンクを無効化」 button), so anyone holding it can no longer post or read the inboxes. " +
        "Only the signed-in owner can do this, not a share-link visitor. It cannot be undone; a new link must be issued on the page.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: false, destructiveHint: true },
      async execute() {
        const session = start();
        if (!session) return { error: NOT_SIGNED_IN };
        if (session.kind !== "owner") return { error: "Only the signed-in owner can revoke the share link." };
        try {
          const data = await call(session, () => revokeShare(session));
          if (!data || !data.ok) return backendError(data, "revoke the share link");
          refresh(session, showShareRevoked);
          return { ok: true, revoked: true };
        } catch (err) {
          return failure(err, "revoke the share link");
        }
      },
    },
  ];
}
