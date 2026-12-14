// A link that opens in a new tab (comment links, posted URLs).
export function externalLink(url, text = url) {
  const a = document.createElement("a");
  a.href = url;
  a.textContent = text;
  a.target = "_blank";
  a.rel = "noopener";
  return a;
}

// The counter + button row under a reply box; the two inboxes
// differ only in the counter's limit label and the button label.
function buildReplyRow(countLabel, buttonLabel) {
  const row = document.createElement("div");
  row.className = "composer-row";
  const count = document.createElement("span");
  count.className = "meta";
  const countValue = document.createElement("span");
  countValue.textContent = "0";
  count.append(countValue, countLabel);
  const replyBtn = document.createElement("button");
  replyBtn.type = "button";
  replyBtn.className = "post-button";
  replyBtn.textContent = buttonLabel;
  replyBtn.disabled = true;
  row.append(count, replyBtn);
  return { row, countValue, replyBtn };
}

export function createCommentView(view) {
  const article = document.createElement("article");
  article.className = "comment-item";

  const meta = document.createElement("p");
  meta.className = "comment-meta";
  const author = document.createElement("strong");
  author.textContent = view.authorLabel || view.authorName;
  meta.append(author);
  if (view.timeLabel) {
    meta.append(" ", view.timeLabel);
  }
  const badge = document.createElement("span");
  badge.className = view.replied ? "badge badge-replied" : "badge";
  badge.textContent = view.badgeLabel;
  meta.append(" ", badge);
  if (view.isQuote) {
    const quoteBadge = document.createElement("span");
    quoteBadge.className = "badge badge-quote";
    quoteBadge.textContent = view.kindBadgeLabel || "引用";
    meta.append(" ", quoteBadge);
  }
  article.append(meta);

  const body = document.createElement("p");
  body.className = "comment-text";
  body.textContent = view.text;
  article.append(body);

  const links = document.createElement("p");
  links.className = "comment-links meta";
  if (view.commentUrl) {
    links.append(externalLink(view.commentUrl, "コメントを見る"));
  }
  if (view.parentUrl) {
    if (links.childNodes.length > 0) {
      links.append(" ／ ");
    }
    links.append(externalLink(view.parentUrl, "返信先の投稿を見る"));
  }
  if (links.childNodes.length > 0) {
    article.append(links);
  }

  // Reply box: same counting rule and no pre-send confirmation,
  // matching the existing post flow.
  const replyText = document.createElement("textarea");
  replyText.rows = 3;
  replyText.placeholder = "返信する文面";
  replyText.setAttribute("aria-label", "返信する文面");

  // Reply method toggle: unchecked sends a normal reply, checked
  // sends the same text as a quote repost (as_quote: true).
  const quoteToggle = document.createElement("label");
  quoteToggle.className = "reply-mode-toggle";
  const quoteCheckbox = document.createElement("input");
  quoteCheckbox.type = "checkbox";
  quoteCheckbox.className = "reply-as-quote";
  quoteCheckbox.setAttribute("aria-label", "引用リポストで返す");
  quoteToggle.append(quoteCheckbox, "引用リポストで返す");

  const { row, countValue, replyBtn } = buildReplyRow(" / 280", "返信する");

  quoteCheckbox.addEventListener("change", () => {
    replyBtn.textContent = quoteCheckbox.checked ? "引用で返す" : "返信する";
  });

  const replyStatus = document.createElement("div");
  replyStatus.className = "comment-reply-status";

  article.append(replyText, quoteToggle, row, replyStatus);
  return { article, replyText, quoteCheckbox, countValue, replyBtn, replyStatus };
}

export function createDmThreadView(view, maxLength) {
  const thread = document.createElement("div");
  thread.className = "dm-thread";

  for (const message of view.messages) {
    const item = document.createElement("div");
    item.className = message.isMine ? "dm-message dm-message-mine" : "dm-message";
    const meta = document.createElement("p");
    meta.className = "dm-message-meta";
    const sender = document.createElement("strong");
    sender.textContent = message.senderLabel;
    meta.append(sender);
    if (message.timeLabel) {
      meta.append(" ", message.timeLabel);
    }
    const body = document.createElement("p");
    body.className = "dm-message-text";
    body.textContent = message.text;
    item.append(meta, body);
    thread.append(item);
  }
  if (view.messages.length === 0) {
    const empty = document.createElement("p");
    empty.className = "meta";
    empty.textContent = "メッセージはありません。";
    thread.append(empty);
  }

  // Reply box: code point count with a 10,000 limit (a different
  // rule from the 280 post count).
  const replyText = document.createElement("textarea");
  replyText.rows = 3;
  replyText.placeholder = "返信する文面";
  replyText.setAttribute("aria-label", "DMに返信する文面");

  const { row, countValue, replyBtn } = buildReplyRow(
    ` / ${maxLength}`,
    "送信する",
  );

  const replyStatus = document.createElement("div");
  replyStatus.className = "comment-reply-status";
  thread.append(replyText, row, replyStatus);
  return { thread, replyText, countValue, replyBtn, replyStatus };
}

export function createDmConversationView(view) {
  const article = document.createElement("article");
  article.className = "comment-item";

  const header = document.createElement("button");
  header.type = "button";
  header.className = "dm-header";
  const who = document.createElement("span");
  const name = document.createElement("strong");
  name.textContent = view.participantLabel;
  who.append(name);
  for (const badge of view.badges) {
    const span = document.createElement("span");
    span.className =
      badge.key === "needs_reply" ? "badge badge-needs-reply" : "badge";
    span.textContent = badge.label;
    who.append(" ", span);
  }
  header.append(who);
  if (view.timeLabel) {
    const time = document.createElement("span");
    time.className = "meta";
    time.textContent = view.timeLabel;
    header.append(time);
  }
  article.append(header);

  const preview = document.createElement("p");
  preview.className = "comment-text dm-preview";
  preview.textContent = view.preview;
  article.append(preview);

  return { article, header };
}
