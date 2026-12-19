// WebMCP tools for the X posting page: read-only views of what the
// page already shows (the comment inbox and the DM inbox) plus a
// local length check for a draft. Nothing here posts, replies, sends
// a DM or marks a DM as read.
//
// The tools reuse the page's own list calls (which carry the owner
// session token or the share token) and its display converters; they
// never see the tokens themselves.
import { normalizeComments } from "./comments.js";
import { normalizeConversations } from "./dms.js";
import { countText, MAX_LENGTH } from "./composer.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_TEXT = 500;
const NOT_READY = "Not signed in. Sign in on the page (or open a share link) first.";

const limitSchema = {
  type: "integer",
  minimum: 1,
  maximum: MAX_LIMIT,
  default: DEFAULT_LIMIT,
  description: `Maximum number of entries to return (default ${DEFAULT_LIMIT}, max ${MAX_LIMIT}).`,
};

export function clampLimit(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(n)));
}

export function trimText(text, max = MAX_TEXT) {
  const chars = [...(typeof text === "string" ? text : "")];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : chars.join("");
}

// Run one list call and return its payload, or { error } for every
// failure (not signed in, expired session or link, backend error,
// network error).
async function read(isReady, call) {
  if (!isReady()) return { error: NOT_READY };
  try {
    const data = await call();
    if (!data || !data.ok) {
      return { error: `tweet-gas returned an error: ${(data && data.error) || "unknown error"}` };
    }
    return data;
  } catch (err) {
    return { error: `Request failed: ${err && err.message ? err.message : String(err)}` };
  }
}

function dryRun(data) {
  return data.dry_run ? { dry_run: true } : {};
}

/**
 * Build the X posting page's WebMCP tools.
 * @param {object} deps
 * @param {() => boolean} deps.isReady  true once an owner session or share token is set
 * @param {() => Promise<object>} deps.listComments  the page's list_comments call
 * @param {() => Promise<object>} deps.listDms  the page's list_dms call
 */
export function buildTweetTools({ isReady, listComments, listDms }) {
  return [
    {
      name: "list_comments",
      description:
        "List replies, mentions and quotes on @freddiefujiwara's posts, newest first, with author, text, time, whether it was already replied to, and its URL on X.",
      inputSchema: {
        type: "object",
        properties: {
          limit: limitSchema,
          status: {
            type: "string",
            enum: ["all", "unreplied", "replied"],
            default: "all",
            description: "Filter by reply status.",
          },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute(input = {}) {
        const data = await read(isReady, listComments);
        if (data.error) return data;
        let views = normalizeComments(data.comments);
        if (input.status === "unreplied") views = views.filter((v) => !v.replied);
        if (input.status === "replied") views = views.filter((v) => v.replied);
        const limit = clampLimit(input.limit);
        return {
          ...dryRun(data),
          total: views.length,
          comments: views.slice(0, limit).map((v) => ({
            comment_id: String(v.commentId),
            author: v.authorLabel,
            text: trimText(v.text),
            created_at: v.createdAt,
            kind: v.kind,
            replied: v.replied,
            url: v.commentUrl,
            in_reply_to_url: v.parentUrl || null,
          })),
        };
      },
    },
    {
      name: "list_dm_conversations",
      description:
        "List X direct-message conversations, most recent first, with the other participants, a short preview of the latest message, and unread / needs-reply flags. Does not mark anything as read.",
      inputSchema: {
        type: "object",
        properties: {
          limit: limitSchema,
          only_unread: { type: "boolean", default: false, description: "Only unread conversations." },
          only_needs_reply: {
            type: "boolean",
            default: false,
            description: "Only conversations waiting for a reply.",
          },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute(input = {}) {
        const data = await read(isReady, listDms);
        if (data.error) return data;
        let views = normalizeConversations(data.conversations);
        if (input.only_unread) views = views.filter((v) => v.unread);
        if (input.only_needs_reply) views = views.filter((v) => v.needsReply);
        const limit = clampLimit(input.limit);
        return {
          ...dryRun(data),
          total: views.length,
          conversations: views.slice(0, limit).map((v) => ({
            conversation_id: String(v.conversationId),
            participants: v.participantLabel,
            preview: v.preview,
            latest_at: v.createdAt,
            unread: v.unread,
            needs_reply: v.needsReply,
            message_count: v.messages.length,
          })),
        };
      },
    },
    {
      name: "get_dm_conversation",
      description:
        "Get the messages of one X direct-message conversation (oldest first, the latest `limit` messages). Does not mark it as read.",
      inputSchema: {
        type: "object",
        properties: {
          conversation_id: {
            type: "string",
            minLength: 1,
            description: "conversation_id from list_dm_conversations.",
          },
          limit: limitSchema,
        },
        required: ["conversation_id"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute(input = {}) {
        const id = typeof input.conversation_id === "string" ? input.conversation_id : "";
        if (!id) return { error: "conversation_id is required." };
        const data = await read(isReady, listDms);
        if (data.error) return data;
        const view = normalizeConversations(data.conversations).find(
          (v) => String(v.conversationId) === id,
        );
        if (!view) return { error: `No conversation with id ${id}.` };
        const limit = clampLimit(input.limit);
        return {
          conversation_id: id,
          participants: view.participantLabel,
          unread: view.unread,
          needs_reply: view.needsReply,
          total_messages: view.messages.length,
          messages: view.messages.slice(-limit).map((m) => ({
            from: m.senderLabel,
            is_mine: m.isMine,
            text: trimText(m.text),
            created_at: m.createdAt,
          })),
        };
      },
    },
    {
      name: "check_post_length",
      description: `Count a draft post's characters with the page's rule (Unicode code points, max ${MAX_LENGTH}) and say whether it fits. Does not post anything.`,
      inputSchema: {
        type: "object",
        properties: {
          text: { type: "string", description: "The draft text to check." },
        },
        required: ["text"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      async execute(input = {}) {
        const length = countText(input.text);
        return {
          length,
          max: MAX_LENGTH,
          remaining: MAX_LENGTH - length,
          fits: length > 0 && length <= MAX_LENGTH,
        };
      },
    },
  ];
}
