import {
  createCommentView,
  createDmConversationView,
  createDmThreadView,
  externalLink,
} from "./inboxView.js";
import "./style.css";
import { CONFIG } from "./config.js";
import { decodeJwtPayload } from "./auth.js";
import { THEME_KEY, resolveTheme, nextTheme, applyTheme } from "./theme.js";
import { countText, canPost } from "./composer.js";
import {
  postTweetWithSession,
  postTweetWithShare,
  validateShareToken,
  shareActionWithSession,
  exchangeSession,
  revokeSession,
  listCommentsWithSession,
  listCommentsWithShare,
  replyCommentWithSession,
  replyCommentWithShare,
  listDmsWithSession,
  listDmsWithShare,
  markDmReadWithSession,
  markDmReadWithShare,
  replyDmWithSession,
  replyDmWithShare,
} from "./post.js";
import {
  loadSavedSessionToken,
  loadSavedSessionEmail,
  saveSessionToken,
  saveSessionEmail,
  clearSavedSession,
} from "./session.js";
import { normalizeComments, inboxNotes, canReply } from "./comments.js";
import {
  normalizeConversations,
  dmNotes,
  canReplyDm,
  countDmText,
  DM_MAX_LENGTH,
} from "./dms.js";
import {
  parseShareToken,
  buildShareUrl,
  shareSecondsLeft,
  formatShareRemaining,
  formatShareExpiry,
} from "./share.js";
import {
  MAX_MEDIA,
  mediaFileError,
  fileToMediaItem,
  mediaPreviewUrl,
} from "./media.js";
import { isStagingBuild, showStagingBanner } from "./staging-banner.js";
import { registerWebMcpTools } from "./webmcp.js";
import { buildTweetTools } from "./webmcpTools.js";
import { buildTweetWriteTools } from "./webmcpWriteTools.js";

if (isStagingBuild()) {
  showStagingBanner();
}

const loadingEl = document.getElementById("boot-loading");
const gateEl = document.getElementById("gate");
const gateErrorEl = document.getElementById("gate-error");
const composerEl = document.getElementById("composer");
const expiredEl = document.getElementById("share-expired");
const textEl = document.getElementById("text");
const postBtn = document.getElementById("post");
const countEl = document.getElementById("count");
const mediaInput = document.getElementById("media");
const mediaNoteEl = document.getElementById("media-note");
const mediaPreviewEl = document.getElementById("media-preview");
const statusEl = document.getElementById("status");
const accountEl = document.getElementById("account");
const logoutBtn = document.getElementById("logout");
const themeBtn = document.getElementById("theme-toggle");
const shareCardEl = document.getElementById("share-card");
const shareIssuedEl = document.getElementById("share-issued");
const shareIssueRowEl = document.getElementById("share-issue-row");
const shareIssueBtn = document.getElementById("share-issue");
const shareReissueBtn = document.getElementById("share-reissue");
const shareRevokeBtn = document.getElementById("share-revoke");
const shareCopyBtn = document.getElementById("share-copy");
const shareUrlEl = document.getElementById("share-url");
const shareRemainingEl = document.getElementById("share-remaining");
const shareExpiresEl = document.getElementById("share-expires");
const shareStatusEl = document.getElementById("share-status");
const inboxEl = document.getElementById("inbox");
const inboxRefreshBtn = document.getElementById("inbox-refresh");
const inboxNoteEl = document.getElementById("inbox-note");
const inboxStatusEl = document.getElementById("inbox-status");
const inboxListEl = document.getElementById("inbox-list");
const inboxEmptyEl = document.getElementById("inbox-empty");
const dmEl = document.getElementById("dm");
const dmRefreshBtn = document.getElementById("dm-refresh");
const dmNoteEl = document.getElementById("dm-note");
const dmStatusEl = document.getElementById("dm-status");
const dmListEl = document.getElementById("dm-list");
const dmEmptyEl = document.getElementById("dm-empty");

let sessionToken = null;
// Set when the page was opened via a temporary access link (#share=…).
let shareToken = null;
let shareExpiresAt = null;

// Theme: same behavior as the health site (dark by default,
// data-theme="light" on <html>, label shows the target theme).
let theme = resolveTheme(localStorage.getItem(THEME_KEY));
applyTheme(document.documentElement, themeBtn, theme);

themeBtn.addEventListener("click", () => {
  theme = nextTheme(theme);
  localStorage.setItem(THEME_KEY, theme);
  applyTheme(document.documentElement, themeBtn, theme);
});

function refreshState() {
  countEl.textContent = countText(textEl.value);
  postBtn.disabled = !canPost(sessionToken || shareToken, textEl.value);
}

textEl.addEventListener("input", refreshState);

// Images attached to the next post: [{ data, type, name }]. Sent
// inline with the post request; cleared after a successful post.
let attachedMedia = [];

function renderMediaPreview() {
  mediaPreviewEl.innerHTML = "";
  attachedMedia.forEach((item, index) => {
    const wrap = document.createElement("span");
    wrap.className = "media-thumb";
    const img = document.createElement("img");
    img.src = mediaPreviewUrl(item);
    img.alt = item.name || "";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "media-remove";
    remove.textContent = "×";
    remove.title = "添付を取り消す";
    remove.addEventListener("click", () => {
      attachedMedia.splice(index, 1);
      renderMediaPreview();
    });
    wrap.append(img, remove);
    mediaPreviewEl.append(wrap);
  });
  mediaNoteEl.textContent = attachedMedia.length
    ? `${attachedMedia.length} / ${MAX_MEDIA} 枚`
    : "";
}

mediaInput.addEventListener("change", async () => {
  const files = [...(mediaInput.files || [])];
  mediaInput.value = "";
  let note = "";
  for (const file of files) {
    if (attachedMedia.length >= MAX_MEDIA) {
      note = `画像は ${MAX_MEDIA} 枚までです`;
      break;
    }
    const error = mediaFileError(file);
    if (error) {
      note = `${file.name}: ${error}`;
      continue;
    }
    try {
      const item = await fileToMediaItem(file);
      attachedMedia.push({ ...item, name: file.name });
    } catch (err) {
      note = `${file.name}: 読み込めませんでした`;
    }
  }
  renderMediaPreview();
  if (note) mediaNoteEl.textContent = note;
});

// Boot starts on the loading screen, not the sign-in gate: while
// the saved session is being restored, showing the Google button
// would read as "not signed in yet". The gate appears only once
// sign-in is truly required — every transition below therefore
// hides the loading screen and lands on exactly one of
// gate / expired / composer.
function showComposer(email) {
  loadingEl.hidden = true;
  gateEl.hidden = true;
  expiredEl.hidden = true;
  composerEl.hidden = false;
  shareCardEl.hidden = false;
  inboxEl.hidden = false;
  dmEl.hidden = false;
  logoutBtn.hidden = false;
  accountEl.textContent = email ? `${email} でログイン中` : "";
  refreshState();
  loadComments();
  loadDms();
}

function showGate() {
  loadingEl.hidden = true;
  gateEl.hidden = false;
  composerEl.hidden = true;
  shareCardEl.hidden = true;
  inboxEl.hidden = true;
  dmEl.hidden = true;
  expiredEl.hidden = true;
  logoutBtn.hidden = true;
}

function showShareComposer() {
  loadingEl.hidden = true;
  gateEl.hidden = true;
  expiredEl.hidden = true;
  composerEl.hidden = false;
  shareCardEl.hidden = true;
  inboxEl.hidden = false;
  dmEl.hidden = false;
  logoutBtn.hidden = true;
  accountEl.textContent = `一時リンクで表示中です（${formatShareExpiry(shareExpiresAt)} まで有効）`;
  refreshState();
  loadComments();
  loadDms();
}

function showShareExpired() {
  shareToken = null;
  shareExpiresAt = null;
  loadingEl.hidden = true;
  gateEl.hidden = true;
  composerEl.hidden = true;
  shareCardEl.hidden = true;
  inboxEl.hidden = true;
  dmEl.hidden = true;
  logoutBtn.hidden = true;
  expiredEl.hidden = false;
}

async function onCredential(response) {
  // No client-side authorization gate: tweet-gas verifies the token
  // and the account, and rejects unauthorized posts server-side.
  const payload = decodeJwtPayload(response.credential);
  // Exchange the (1-hour) ID token for a 30-day owner session and
  // save that, so the next visit restores the session instead of
  // starting at the gate.
  let data = null;
  try {
    data = await exchangeSession(CONFIG.GAS_ENDPOINT, response.credential);
  } catch {
    data = null;
  }
  if (!data || !data.ok || !data.session_token) {
    gateErrorEl.textContent = "ログインに失敗しました。もう一度お試しください。";
    return;
  }
  sessionToken = data.session_token;
  saveSessionToken(sessionToken);
  saveSessionEmail(payload.email || "");
  showComposer(payload.email);
}

logoutBtn.addEventListener("click", () => {
  const endingSession = sessionToken;
  sessionToken = null;
  clearSavedSession();
  if (endingSession) {
    // Revoke the owner session server-side; local logout proceeds
    // regardless of the outcome.
    revokeSession(CONFIG.GAS_ENDPOINT, endingSession).catch(() => {});
  }
  if (window.google) {
    google.accounts.id.disableAutoSelect();
  }
  gateErrorEl.textContent = "";
  showGate();
});

// Shown on the gate when a saved owner session turned out to be
// dead and the visitor is asked to sign in again.
const SESSION_EXPIRED_TEXT =
  "ログインの有効期限が切れました。再度ログインしてください。";

// The saved owner session turned out to be dead (expired or
// revoked): drop it and return to the sign-in gate.
function expireSession() {
  sessionToken = null;
  clearSavedSession();
  gateErrorEl.textContent = SESSION_EXPIRED_TEXT;
  showGate();
  initGoogleSignIn();
}

// The GIS client script arrives async; poll for it briefly. If
// it never shows up — an ad blocker can swallow it — the gate
// says so after a few seconds instead of leaving the sign-in
// area silently empty forever.
const SIGNIN_SCRIPT_ERROR_TEXT =
  "Googleログインスクリプトの読み込みに失敗しました。広告ブロック等を解除して再読み込みしてください。";
let signInScriptWaitMs = 0;

function initGoogleSignIn() {
  if (!window.google || !window.google.accounts) {
    if (signInScriptWaitMs >= 3000) {
      gateErrorEl.textContent = SIGNIN_SCRIPT_ERROR_TEXT;
      return;
    }
    signInScriptWaitMs += 300;
    setTimeout(initGoogleSignIn, 300);
    return;
  }
  signInScriptWaitMs = 0;
  if (gateErrorEl.textContent === SIGNIN_SCRIPT_ERROR_TEXT) {
    gateErrorEl.textContent = "";
  }
  window.google.accounts.id.initialize({
    client_id: CONFIG.GOOGLE_CLIENT_ID,
    callback: onCredential,
  });
  window.google.accounts.id.renderButton(document.getElementById("signin"), {
    theme: "outline",
    size: "large",
    text: "signin_with",
    shape: "pill",
  });
}

// --- Temporary access link (share mode) ---

async function enterShareMode(token) {
  try {
    const data = await validateShareToken(CONFIG.GAS_ENDPOINT, token);
    if (data.ok && data._share) {
      shareToken = token;
      shareExpiresAt = data._share.expires_at;
      showShareComposer();
    } else {
      showShareExpired();
    }
  } catch {
    showShareExpired();
  }
}

// --- Owner's share administration card ---

function renderIssuedShare(data) {
  const base = `${window.location.origin}${window.location.pathname}`;
  shareUrlEl.value = buildShareUrl(base, data.share_token);
  shareRemainingEl.textContent = formatShareRemaining(
    shareSecondsLeft(data.expires_at, Date.now()),
  );
  shareExpiresEl.textContent = formatShareExpiry(data.expires_at);
  shareIssuedEl.hidden = false;
  shareIssueRowEl.hidden = true;
  shareStatusEl.textContent = "";
  shareCopyBtn.textContent = "URLをコピー";
}

async function issueShare() {
  shareStatusEl.textContent = "発行しています…";
  try {
    const data = await shareActionWithSession(CONFIG.GAS_ENDPOINT, sessionToken, "issue_share");
    if (data.ok) {
      renderIssuedShare(data);
    } else {
      shareStatusEl.textContent = "発行に失敗しました：" + data.error;
    }
  } catch (err) {
    shareStatusEl.textContent = "通信に失敗しました：" + err;
  }
}

shareIssueBtn.addEventListener("click", issueShare);
shareReissueBtn.addEventListener("click", issueShare);

function showShareRevoked() {
  shareIssuedEl.hidden = true;
  shareIssueRowEl.hidden = false;
  shareUrlEl.value = "";
  shareStatusEl.textContent = "リンクを無効化しました。";
}

shareRevokeBtn.addEventListener("click", async () => {
  shareStatusEl.textContent = "無効化しています…";
  try {
    const data = await shareActionWithSession(CONFIG.GAS_ENDPOINT, sessionToken, "revoke_share");
    if (data.ok) {
      showShareRevoked();
    } else {
      shareStatusEl.textContent = "無効化に失敗しました：" + data.error;
    }
  } catch (err) {
    shareStatusEl.textContent = "通信に失敗しました：" + err;
  }
});

shareCopyBtn.addEventListener("click", async () => {
  const url = shareUrlEl.value;
  if (!url) return;
  let copied = false;
  try {
    await navigator.clipboard.writeText(url);
    copied = true;
  } catch {
    shareUrlEl.focus();
    shareUrlEl.select();
    try { copied = document.execCommand("copy") === true; } catch { /* Manual copy remains available. */ }
  }
  if (shareUrlEl.value !== url) return;
  shareCopyBtn.textContent = copied ? "コピーしました" : "URLをコピー";
  shareStatusEl.textContent = copied ? "" : "コピーできませんでした。URLを長押ししてコピーしてください。";
  if (copied) setTimeout(() => {
    if (shareUrlEl.value === url) shareCopyBtn.textContent = "URLをコピー";
  }, 2000);
});

// WebMCP: let an AI agent in the browser read the comment and DM
// inboxes through the same list calls the page makes. These read
// tools never post, reply or mark read; the write tools are below.
// Nothing happens in browsers without WebMCP.
registerWebMcpTools(
  buildTweetTools({
    isReady: () => Boolean(sessionToken || shareToken),
    listComments: () =>
      shareToken
        ? listCommentsWithShare(CONFIG.GAS_ENDPOINT, shareToken)
        : listCommentsWithSession(CONFIG.GAS_ENDPOINT, sessionToken),
    listDms: () =>
      shareToken
        ? listDmsWithShare(CONFIG.GAS_ENDPOINT, shareToken)
        : listDmsWithSession(CONFIG.GAS_ENDPOINT, sessionToken),
  }),
);

// The session WebMCP write tools act as: the owner session while it is
// still the one saved on this device, or the share link while it is
// still the one in the address bar and has not expired. null otherwise.
// The tools only pass it back into the calls below; they never return it.
function currentWebMcpSession() {
  if (shareToken) {
    if (parseShareToken(window.location.hash) !== shareToken) return null;
    const left = shareSecondsLeft(shareExpiresAt, Date.now());
    return left !== null && left > 0 ? { kind: "share", token: shareToken } : null;
  }
  if (sessionToken && loadSavedSessionToken() === sessionToken) {
    return { kind: "owner", token: sessionToken };
  }
  return null;
}

// True while a reply box in that list has unsent text; reloading the
// list would rebuild it and lose what is being typed.
function hasUnsentText(listEl) {
  return [...listEl.querySelectorAll("textarea")].some((el) => el.value.trim() !== "");
}

// WebMCP write tools: post, reply, send a DM, mark a DM read, revoke the
// share link — the same calls the buttons above make. Outward actions
// (they post on X or send DMs) and say so in their descriptions.
registerWebMcpTools(
  buildTweetWriteTools({
    currentSession: currentWebMcpSession,
    post: (s, text, media) => {
      const options = media.length ? { media } : undefined;
      return s.kind === "share"
        ? postTweetWithShare(CONFIG.GAS_ENDPOINT, s.token, text, options)
        : postTweetWithSession(CONFIG.GAS_ENDPOINT, s.token, text, options);
    },
    replyComment: (s, commentId, text, asQuote) =>
      s.kind === "share"
        ? replyCommentWithShare(CONFIG.GAS_ENDPOINT, s.token, commentId, text, { asQuote })
        : replyCommentWithSession(CONFIG.GAS_ENDPOINT, s.token, commentId, text, { asQuote }),
    listDms: (s) =>
      s.kind === "share"
        ? listDmsWithShare(CONFIG.GAS_ENDPOINT, s.token)
        : listDmsWithSession(CONFIG.GAS_ENDPOINT, s.token),
    markDmRead: (s, conversationId, eventId) =>
      s.kind === "share"
        ? markDmReadWithShare(CONFIG.GAS_ENDPOINT, s.token, conversationId, eventId)
        : markDmReadWithSession(CONFIG.GAS_ENDPOINT, s.token, conversationId, eventId),
    replyDm: (s, conversationId, text) =>
      s.kind === "share"
        ? replyDmWithShare(CONFIG.GAS_ENDPOINT, s.token, conversationId, text)
        : replyDmWithSession(CONFIG.GAS_ENDPOINT, s.token, conversationId, text),
    revokeShare: (s) => shareActionWithSession(CONFIG.GAS_ENDPOINT, s.token, "revoke_share"),
    refreshComments: () => {
      if (!hasUnsentText(inboxListEl)) loadComments();
    },
    refreshDms: () => {
      if (!hasUnsentText(dmListEl)) loadDms();
    },
    showShareRevoked,
  }),
);

window.addEventListener("load", () => {
  const tokenFromHash = parseShareToken(window.location.hash);
  if (tokenFromHash) {
    enterShareMode(tokenFromHash);
    return;
  }
  const savedSession = loadSavedSessionToken();
  if (savedSession) {
    sessionToken = savedSession;
    showComposer(loadSavedSessionEmail());
    return;
  }
  showGate();
  initGoogleSignIn();
});

// Replace an element's content with a single error message.
function showErrorIn(el, message) {
  el.innerHTML = "";
  const span = document.createElement("span");
  span.className = "error";
  span.textContent = message;
  el.append(span);
}

function showError(message) {
  showErrorIn(statusEl, message);
  postBtn.disabled = false;
}

// --- Comment inbox ---

function showInboxError(message) {
  showErrorIn(inboxStatusEl, message);
}

// Show a failed reply/send in its status area and re-enable the
// button so the user can retry.
function showReplyError(replyStatus, replyBtn, message) {
  showErrorIn(replyStatus, message);
  replyBtn.disabled = false;
}

function renderComment(view) {
  const { article, replyText, quoteCheckbox, countValue, replyBtn, replyStatus } =
    createCommentView(view);

  replyText.addEventListener("input", () => {
    countValue.textContent = countText(replyText.value);
    replyBtn.disabled = !canReply(sessionToken || shareToken, replyText.value);
  });

  replyBtn.addEventListener("click", async () => {
    replyBtn.disabled = true;
    const asQuote = quoteCheckbox.checked;
    replyStatus.textContent = asQuote ? "引用リポストしています…" : "返信しています…";
    try {
      const data = shareToken
        ? await replyCommentWithShare(CONFIG.GAS_ENDPOINT, shareToken, view.commentId, replyText.value, { asQuote })
        : await replyCommentWithSession(CONFIG.GAS_ENDPOINT, sessionToken, view.commentId, replyText.value, { asQuote });
      if (data.ok) {
        replyStatus.innerHTML = "";
        if (data.dry_run) {
          replyStatus.textContent = asQuote
            ? "ステージングでは引用リポストしません（ドライラン）。"
            : "ステージングでは返信しません（ドライラン）。";
        } else if (data.url) {
          const a = externalLink(data.url);
          replyStatus.append(asQuote ? "引用リポストしました：\n" : "返信しました：\n", a);
          if (data.verifiedText != null) {
            replyStatus.append("\n確認済みの本文：" + data.verifiedText);
          }
        } else {
          replyStatus.textContent = asQuote ? "引用リポストしました。" : "返信しました。";
        }
        replyText.value = "";
        countValue.textContent = "0";
        quoteCheckbox.checked = false;
        replyBtn.textContent = "返信する";
        // Refresh so the replied state (badge) becomes visible.
        await loadComments();
      } else if (shareToken && data.error === "unauthorized") {
        showShareExpired();
      } else {
        showReplyError(replyStatus, replyBtn, "失敗しました：" + data.error);
      }
    } catch (err) {
      showReplyError(replyStatus, replyBtn, "通信に失敗しました：" + err);
    }
  });

  return article;
}

async function loadComments() {
  if (!(sessionToken || shareToken)) {
    return;
  }
  inboxRefreshBtn.disabled = true;
  inboxStatusEl.textContent = "読み込んでいます…";
  try {
    const data = shareToken
      ? await listCommentsWithShare(CONFIG.GAS_ENDPOINT, shareToken)
      : await listCommentsWithSession(CONFIG.GAS_ENDPOINT, sessionToken);
    if (data.ok) {
      inboxStatusEl.textContent = "";
      const notes = inboxNotes(data);
      inboxNoteEl.hidden = notes.length === 0;
      inboxNoteEl.textContent = notes.join(" ");
      const views = normalizeComments(data.comments);
      inboxListEl.innerHTML = "";
      for (const view of views) {
        inboxListEl.append(renderComment(view));
      }
      inboxEmptyEl.hidden = views.length !== 0 || Boolean(data.dry_run);
    } else if (shareToken && data.error === "unauthorized") {
      showShareExpired();
    } else if (sessionToken && data.error === "unauthorized") {
      expireSession();
    } else {
      showInboxError("取得に失敗しました：" + data.error);
    }
  } catch (err) {
    showInboxError("通信に失敗しました：" + err);
  } finally {
    inboxRefreshBtn.disabled = false;
  }
}

inboxRefreshBtn.addEventListener("click", loadComments);

// --- DM inbox ---
// Independent from the comment inbox: both load in parallel after
// sign-in, and a failure in one never blocks the other.

// Conversation views from the latest list_dms response.
let dmViews = [];
// True when the latest list response was a dry run (staging). While
// dry-running, opening a conversation must not call mark_dm_read.
let dmDryRun = false;
// Conversation whose thread is currently expanded.
let openDmConversationId = null;
// Conversations a mark_dm_read request was already sent for, so
// reopening never sends it twice.
const dmMarkRequested = new Set();
// Notice to show inside a thread after a reply-triggered reload
// rebuilds the DOM (e.g. the staging dry-run message).
let dmThreadNotice = null;

function showDmError(message) {
  showErrorIn(dmStatusEl, message);
}

function renderDmThread(view) {
  const { thread, replyText, countValue, replyBtn, replyStatus } =
    createDmThreadView(view, DM_MAX_LENGTH);
  if (dmThreadNotice && dmThreadNotice.conversationId === view.conversationId) {
    replyStatus.textContent = dmThreadNotice.text;
    dmThreadNotice = null;
  }

  replyText.addEventListener("input", () => {
    countValue.textContent = countDmText(replyText.value);
    replyBtn.disabled = !canReplyDm(sessionToken || shareToken, replyText.value);
  });

  replyBtn.addEventListener("click", async () => {
    replyBtn.disabled = true;
    replyStatus.textContent = "送信しています…";
    try {
      const data = shareToken
        ? await replyDmWithShare(CONFIG.GAS_ENDPOINT, shareToken, view.conversationId, replyText.value)
        : await replyDmWithSession(CONFIG.GAS_ENDPOINT, sessionToken, view.conversationId, replyText.value);
      if (data.ok) {
        replyText.value = "";
        countValue.textContent = "0";
        dmThreadNotice = {
          conversationId: view.conversationId,
          text: data.dry_run
            ? "ステージングではDMを送信しません（ドライラン）。"
            : "送信しました。",
        };
        // Reload so state changes (badges, latest message) show;
        // the open conversation stays open.
        await loadDms();
      } else if (shareToken && data.error === "unauthorized") {
        showShareExpired();
      } else {
        showReplyError(replyStatus, replyBtn, "失敗しました：" + data.error);
      }
    } catch (err) {
      showReplyError(replyStatus, replyBtn, "通信に失敗しました：" + err);
    }
  });

  return thread;
}

async function markDmConversationRead(view) {
  if (!view.unread || dmDryRun || !view.latestEventId) {
    return;
  }
  if (dmMarkRequested.has(view.conversationId)) {
    return;
  }
  dmMarkRequested.add(view.conversationId);
  // Optimistically clear the unread badge; a failed request leaves
  // the guard in place so it is not retried in a loop.
  view.unread = false;
  view.badges = view.badges.filter((b) => b.key !== "unread");
  view.badgeLabels = view.badges.map((b) => b.label);
  try {
    const data = shareToken
      ? await markDmReadWithShare(CONFIG.GAS_ENDPOINT, shareToken, view.conversationId, view.latestEventId)
      : await markDmReadWithSession(CONFIG.GAS_ENDPOINT, sessionToken, view.conversationId, view.latestEventId);
    if (!data.ok && shareToken && data.error === "unauthorized") {
      showShareExpired();
    }
  } catch {
    // Read-marking is best-effort: the thread is already open and
    // the next list reload will show the server's state.
  }
}

function renderDmConversation(view) {
  const { article, header } = createDmConversationView(view);
  header.addEventListener("click", () => {
    if (openDmConversationId === view.conversationId) {
      openDmConversationId = null;
      renderDmList();
    } else {
      openDmConversationId = view.conversationId;
      renderDmList();
      // Opening an unread conversation marks it read (once).
      markDmConversationRead(view).then(() => {
        if (openDmConversationId === view.conversationId) {
          renderDmList();
        }
      });
    }
  });
  if (openDmConversationId === view.conversationId) {
    article.append(renderDmThread(view));
  }
  return article;
}

function renderDmList() {
  dmListEl.innerHTML = "";
  for (const view of dmViews) {
    dmListEl.append(renderDmConversation(view));
  }
  dmEmptyEl.hidden = dmViews.length !== 0 || dmDryRun;
}

async function loadDms() {
  if (!(sessionToken || shareToken)) {
    return;
  }
  dmRefreshBtn.disabled = true;
  dmStatusEl.textContent = "読み込んでいます…";
  try {
    const data = shareToken
      ? await listDmsWithShare(CONFIG.GAS_ENDPOINT, shareToken)
      : await listDmsWithSession(CONFIG.GAS_ENDPOINT, sessionToken);
    if (data.ok) {
      dmStatusEl.textContent = "";
      dmDryRun = Boolean(data.dry_run);
      const notes = dmNotes(data);
      dmNoteEl.hidden = notes.length === 0;
      dmNoteEl.textContent = notes.join(" ");
      dmViews = normalizeConversations(data.conversations);
      renderDmList();
    } else if (shareToken && data.error === "unauthorized") {
      showShareExpired();
    } else if (sessionToken && data.error === "unauthorized") {
      expireSession();
    } else {
      showDmError("取得に失敗しました：" + data.error);
    }
  } catch (err) {
    showDmError("通信に失敗しました：" + err);
  } finally {
    dmRefreshBtn.disabled = false;
  }
}

dmRefreshBtn.addEventListener("click", loadDms);

postBtn.addEventListener("click", async () => {
  postBtn.disabled = true;
  statusEl.textContent = "投稿しています…";
  try {
    const media = attachedMedia.map(({ data, type }) => ({ data, type }));
    const options = media.length ? { media } : undefined;
    const data = shareToken
      ? await postTweetWithShare(CONFIG.GAS_ENDPOINT, shareToken, textEl.value, options)
      : await postTweetWithSession(CONFIG.GAS_ENDPOINT, sessionToken, textEl.value, options);
    if (data.ok) {
      statusEl.innerHTML = "";
      const a = externalLink(data.url);
      statusEl.append(
        "投稿しました：\n",
        a,
        "\n" +
          (data.verifiedText != null
            ? "確認済みの本文：" + data.verifiedText
            : "（投稿の確認リクエストは失敗しました。リンク先でご確認ください）"),
      );
      textEl.value = "";
      attachedMedia = [];
      renderMediaPreview();
      refreshState();
    } else if (shareToken && data.error === "unauthorized") {
      // The link expired or was revoked while composing.
      showShareExpired();
    } else {
      showError("失敗しました：" + data.error);
    }
  } catch (err) {
    showError("通信に失敗しました：" + err);
  }
});
