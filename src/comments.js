// Pure helpers for the comment inbox: request payload building and
// display-data conversion. DOM rendering lives in inboxView.js; keeping
// this logic separate makes it unit-testable without a document.
import { countText, MAX_LENGTH } from "./composer.js";

// Shown whenever the backend reports dry_run (staging never fetches
// or posts real comments).
export const DRY_RUN_NOTE = "ステージングではコメントを取得しません";

/**
 * A text field from the API as a string: strings pass through,
 * numbers stringify, and anything else (null, arrays, objects —
 * including values whose toString is not a function, which throw on
 * conversion) reads as empty. Shared with dms.js.
 */
export function asText(value) {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    return String(value);
  }
  return "";
}

// --- Request payloads ---
// Auth follows the existing post pattern: the owner's 30-day session
// token as { session_token }, a temporary access link as
// { share_token }, or (only for the sign-in exchange itself) the
// Google ID token as { idToken }.
// A share token, when present, takes precedence (same as posting).

/** The auth field every payload carries; shared with dms.js. */
export function authFields(auth) {
  if (auth?.shareToken) {
    return { share_token: auth.shareToken };
  }
  if (auth?.sessionToken) {
    return { session_token: auth.sessionToken };
  }
  return { idToken: auth?.idToken ?? null };
}

export function buildListCommentsPayload(auth) {
  return { ...authFields(auth), action: "list_comments" };
}

/**
 * Whether a reply should be sent as a quote repost.
 * Accepts a boolean, or an options object shaped as
 * { asQuote: true } / { as_quote: true }.
 */
export function isQuoteReply(options) {
  if (options === true) {
    return true;
  }
  if (options && typeof options === "object") {
    return Boolean(options.asQuote ?? options.as_quote);
  }
  return false;
}

export function buildReplyCommentPayload(auth, commentId, text, options) {
  const extra = isQuoteReply(options) ? { as_quote: true } : {};
  return {
    ...authFields(auth),
    action: "reply_comment",
    comment_id: commentId,
    text,
    ...extra,
  };
}

// --- Links ---

/** Canonical URL of the comment itself on X. */
export function commentUrl(comment) {
  const commentId = asText(comment?.comment_id);
  if (!commentId) {
    return "";
  }
  const username = asText(comment?.author_username);
  if (username) {
    return `https://x.com/${username}/status/${commentId}`;
  }
  return `https://x.com/i/status/${commentId}`;
}

/** URL of our tweet the comment replied to, or "" when unknown. */
export function parentTweetUrl(comment) {
  const parentId = asText(comment?.in_reply_to_tweet_id);
  if (!parentId) {
    return "";
  }
  return `https://x.com/i/status/${parentId}`;
}

// --- Status badge ---

export function isReplied(comment) {
  return comment?.status === "replied";
}

export function badgeFor(comment) {
  return isReplied(comment)
    ? { label: "返信済み", replied: true }
    : { label: "未返信", replied: false };
}

// --- Kind badge ---
// list_comments items carry `kind`: "mention" | "reply" | "quote".
// Only quote items get an extra badge; mention/reply and legacy
// items without a kind get none.

export function isQuote(comment) {
  return comment?.kind === "quote";
}

export function kindBadgeFor(comment) {
  return isQuote(comment) ? { label: "引用", kind: "quote" } : null;
}

/**
 * All badges for a comment, status badge first, then the kind
 * badge when present. Always returns at least the status badge.
 */
export function badgesFor(comment) {
  const status = badgeFor(comment);
  const badges = [{ key: "status", label: status.label, replied: status.replied }];
  const kind = kindBadgeFor(comment);
  if (kind) {
    badges.push({ key: "quote", label: kind.label, kind: kind.kind });
  }
  return badges;
}

// --- Time formatting ---

/** "2026/11/10 14:53" in local time; "" when the value is invalid. */
export function formatCommentTime(value) {
  if (typeof value !== "string" && typeof value !== "number") {
    return "";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// --- Display data ---

/** Convert one API comment into the shape the inbox renders. */
export function toCommentView(comment) {
  const badge = badgeFor(comment);
  const kindBadge = kindBadgeFor(comment);
  const name = asText(comment?.author_name);
  const username = asText(comment?.author_username);
  return {
    commentId: comment?.comment_id ?? "",
    authorName: name,
    authorUsername: username,
    authorLabel: username ? `${name}（@${username}）` : name,
    text: asText(comment?.text),
    createdAt: comment?.created_at ?? "",
    timeLabel: formatCommentTime(comment?.created_at),
    commentUrl: commentUrl(comment ?? {}),
    parentUrl: parentTweetUrl(comment ?? {}),
    status: comment?.status ?? "new",
    replied: badge.replied,
    badgeLabel: badge.label,
    kind: comment?.kind ?? null,
    isQuote: Boolean(kindBadge),
    kindBadgeLabel: kindBadge?.label ?? null,
    badges: badgesFor(comment),
    ourReplyId: comment?.our_reply_id ?? null,
  };
}

/**
 * Convert the API list into display data, newest first. The API
 * already returns newest first; sorting a copy defensively keeps the
 * display correct even if the order ever changes.
 */
export function normalizeComments(comments) {
  if (!Array.isArray(comments)) {
    return [];
  }
  // Only string times parse; anything else is NaN, which the sort
  // treats as "equal" — a deformed created_at must not throw inside
  // Date.parse (it coerces its argument) and kill the whole inbox.
  const timeOf = (comment) => {
    const value = comment?.created_at;
    return typeof value === "string" ? Date.parse(value) : NaN;
  };
  return [...comments]
    .sort((a, b) => timeOf(b) - timeOf(a))
    .map(toCommentView);
}

// --- Response notes ---

/**
 * Notes to show above a list: the staging note when the response
 * is a dry run, plus the backend's own note when one is present.
 * Shared with dms.js, which passes its own dry-run note.
 */
export function responseNotes(data, dryRunNote) {
  const notes = [];
  if (data?.dry_run) {
    notes.push(dryRunNote);
  }
  if (typeof data?.note === "string" && data.note) {
    notes.push(data.note);
  }
  return notes;
}

export function inboxNotes(data) {
  return responseNotes(data, DRY_RUN_NOTE);
}

// --- Reply validation (same counting rule as posting) ---

export function canReply(authenticated, text) {
  const len = countText(text ?? "");
  return Boolean(authenticated) && len > 0 && len <= MAX_LENGTH;
}
