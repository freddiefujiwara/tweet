# tweet

A small web page to post to X (@freddiefujiwara). The backend is the `tweet-gas` repository.

## How it works

- Sign in with Google.
- Only one authorized Google account can post. The page checks the email, and the backend checks the ID token again with the same rule.
- Type the text and press the post button. The page sends the ID token and the text to the tweet-gas web app.
- After posting, the page shows the tweet URL and the text that the backend read back from X.

## WebMCP tools (read-only)

On browsers that support [WebMCP](https://developer.chrome.com/docs/ai/webmcp)
(a Chrome origin trial; it needs the flag or an origin-trial token), the page registers these tools so an AI agent in the browser can read the inboxes without clicking. They use the page's own signed-in session (or share link). They do not post, reply, send DMs or mark DMs as read. In other browsers nothing happens (`src/webmcp.js`, `src/webmcpTools.js`).

- `list_comments`: replies, mentions and quotes on my posts, newest first (filter: all / unreplied / replied).
- `list_dm_conversations`: DM conversations with a preview and unread / needs-reply flags.
- `get_dm_conversation`: the messages of one DM conversation.
- `check_post_length`: counts a draft with the page's rule (max 280).

## Setup

1. Set two values in `config.js`.
   - `GOOGLE_CLIENT_ID`: the OAuth 2.0 web client ID for Google Sign-In. You can use the same client as the health site. Add this site's origin to the client's authorized JavaScript origins.
   - `GAS_ENDPOINT`: the `/exec` URL of the tweet-gas web app.
2. Turn on GitHub Pages for this repository.

## Notes

- The character count is simple (max 280). X makes the final decision for URLs and emoji.
- To delete a post, use X.
