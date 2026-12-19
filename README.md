# tweet

A small web page to post to X (@freddiefujiwara). The backend is the `tweet-gas` repository.

## How it works

- Sign in with Google.
- Only one authorized Google account can post. The page checks the email, and the backend checks the ID token again with the same rule.
- Type the text and press the post button. The page sends the ID token and the text to the tweet-gas web app.
- After posting, the page shows the tweet URL and the text that the backend read back from X.

## WebMCP tools

On browsers that support [WebMCP](https://developer.chrome.com/docs/ai/webmcp)
(a Chrome origin trial; it needs the flag or an origin-trial token), the page registers these tools so an AI agent in the browser can use the page without clicking. They use the page's own signed-in session (or share link) and never return a token or a share URL. In other browsers nothing happens (`src/webmcp.js`, `src/webmcpTools.js`, `src/webmcpWriteTools.js`).

Read-only (they do not post, reply, send DMs or mark DMs as read):

- `list_comments`: replies, mentions and quotes on my posts, newest first (filter: all / unreplied / replied).
- `list_dm_conversations`: DM conversations with a preview and unread / needs-reply flags.
- `get_dm_conversation`: the messages of one DM conversation.
- `check_post_length`: counts a draft with the page's rule (max 280).

Write (only while signed in on the page or opened with a live share link). Right before every request, and again when it answers, each call checks that the session is still the one saved on this device (or the share link in the address bar, not expired). After a sign-out, a switch to another link or expiry, the call stops with an error and does not update the screen.

- `post_to_x`: posts publicly on X (optional images, base64). Cannot be undone here.
- `reply_to_comment`: replies to a comment, or quote-reposts it (`as_quote: true`). Public on X.
- `send_dm_reply`: sends a message in an existing DM conversation. The other people read it.
- `mark_dm_read`: marks an unread DM conversation as read, like opening it. The other people may see it.
- `revoke_share_link`: revokes the temporary share link (owner only).

When the backend dry-runs (staging does for replies, DMs and read-marking), the tools report `dry_run: true`.

## Setup

1. Set two values in `config.js`.
   - `GOOGLE_CLIENT_ID`: the OAuth 2.0 web client ID for Google Sign-In. You can use the same client as the health site. Add this site's origin to the client's authorized JavaScript origins.
   - `GAS_ENDPOINT`: the `/exec` URL of the tweet-gas web app.
2. Turn on GitHub Pages for this repository.

## Notes

- The character count is simple (max 280). X makes the final decision for URLs and emoji.
- To delete a post, use X.
