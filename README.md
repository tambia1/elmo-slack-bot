# Elmo, a Slack bot powered by Claude

Mention `@Elmo` in a channel ("what do you think @Elmo?") and Elmo replies in a thread.
Before answering, it reads the mention plus the 20 messages before it (or the thread, if you're in one),
sends them to Claude and posts Claude's answer.

```
Slack  --app_mention-->  Elmo (this app, Socket Mode)
                           |-- conversations.history / replies  (last 20 messages)
                           |-- Claude API (claude-haiku-5-5 by default)
Slack  <--chat.update----- '
```

## 1. Create the Slack app (about 5 minutes)

1. Go to <https://api.slack.com/apps>, click **Create New App**, then **From a manifest**.
2. Pick your workspace, paste the contents of [`slack-app-manifest.yaml`](slack-app-manifest.yaml) and click **Create**.
3. **Basic Information → App-Level Tokens → Generate Token and Scopes.** Name it `socket`, add the
   `connections:write` scope and click **Generate**. Copy the `xapp-...` token. This is `SLACK_APP_TOKEN`.
4. **Install App → Install to Workspace** (a workspace admin may need to approve it).
   Copy the **Bot User OAuth Token** (`xoxb-...`). This is `SLACK_BOT_TOKEN`.

## 2. Get an Anthropic API key

Create one at <https://platform.claude.com> (Settings → API Keys). This is `ANTHROPIC_API_KEY`.

## 3. Configure and run

```bash
npm install
```

```bash
cp .env.example .env
```

Fill in the three tokens in `.env`, then start Elmo:

```bash
npm run dev
```

You should see `Elmo is running`. Because it uses Socket Mode, it works from your laptop with no public URL.

For production, build and run the compiled version:

```bash
npm run build && npm start
```

## 4. Use it

In Slack, invite Elmo to a channel:

```
/invite @Elmo
```

Then ask something like `what do you think @Elmo?`. Elmo posts "_Elmo is thinking..._" and replaces it with the answer.

You can also message Elmo directly: open Elmo in Slack's sidebar (or search for it) and type in its **Messages** tab.
No `@` needed; every message there is a question, and Elmo uses the earlier messages in that DM as context.

## Running on a local model with Ollama (optional)

Instead of Claude, Elmo can use a model running on your own machine through [Ollama](https://ollama.com).
It's free and nothing leaves your computer, but answers are usually weaker and slower, especially PR reviews.

1. Make sure Ollama is running and has the model (`ollama list`; `ollama pull <model>` if not).
2. In `.env` set:

   ```bash
   AI_PROVIDER=ollama
   OLLAMA_MODEL=qwen4:35b-a3b
   ```

3. Restart Elmo. The terminal says `Elmo is running (ollama at http://localhost:11434, model ...)`.

`ANTHROPIC_API_KEY` isn't needed in this mode. To go back to Claude, set `AI_PROVIDER=claude` and restart.

The first question after a while is slow because Ollama loads the model into memory.
If replies seem to ignore earlier messages or a PR's code, raise `OLLAMA_CONTEXT` (uses more memory).

The model stays in memory for `OLLAMA_KEEP_ALIVE` (5 minutes by default) after each reply, so the next
question is fast. When you stop Elmo (Ctrl+C), it tells Ollama to unload its models and frees that memory.

## Personality

Edit [`personality.md`](personality.md) to change how Elmo talks. Elmo reads it for every question, so changes
apply to the next reply without a restart. Short, specific lines work best, especially with local models.
It only affects chat replies; PR reviews stay neutral. Empty or delete the file for the default tone.

## PR reviews (optional)

Paste a GitHub pull request link in a mention:

```
@Elmo review https://github.com/your-org/your-repo/pull/123
@Elmo can you check this one for security issues? https://github.com/your-org/your-repo/pull/124
```

Elmo reads the PR (description, diff and the full versions of the changed files) and posts a review in the
thread, grouped into *Must fix*, *Should fix* and *Nit*. It only reads from GitHub and never comments on the PR.

**Setup**

1. On GitHub go to **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. **Resource owner:** the account or organization that owns the repos.
3. **Repository access:** *Only select repositories*, then pick the repos Elmo may review (you can add more later).
4. **Permissions → Repository permissions:** *Contents: Read-only* and *Pull requests: Read-only*.
5. Put the token in `.env` as `GITHUB_TOKEN=github_pat_...`, and optionally list the repos in `ALLOWED_REPOS`.
6. Restart Elmo. The terminal says `PR reviews enabled`.

If the owner is an organization, an org admin may need to approve the token.

**Repos under several owners:** a fine-grained token covers one owner, so create one token per owner and set
`GITHUB_TOKENS=my-org=github_pat_aaa,my-username=github_pat_bbb` instead.

A review sends much more text to Claude than a chat reply: roughly $0.05–$0.50 per PR, depending on its size.

## Settings (`.env`)

| Variable | Default | Meaning |
|---|---|---|
| `CONTEXT_MESSAGES` | `20` | How many earlier messages Claude sees |
| `AI_PROVIDER` | `claude` | `claude` (Anthropic API) or `ollama` (local models) |
| `CLAUDE_MODEL` | `claude-haiku-5-5` | Claude model to use (other options and prices are listed in `.env.example`) |
| `OLLAMA_MODEL` | empty | Ollama model name from `ollama list` (required when `AI_PROVIDER=ollama`) |
| `OLLAMA_REVIEW_MODEL` | `OLLAMA_MODEL` | Different Ollama model for PR reviews |
| `OLLAMA_URL` | `http://localhost:11434` | Where Ollama runs |
| `OLLAMA_CONTEXT` | `32768` | Tokens the local model can read at once |
| `OLLAMA_THINK` | `false` | `true` lets thinking models reason first: better answers, much slower |
| `OLLAMA_KEEP_ALIVE` | `5m` | How long the model stays in memory after a reply (`0` = unload right away) |
| `REPLY_IN_THREAD` | `true` | `false` replies straight in the channel instead of a thread |
| `GITHUB_TOKEN` | empty | GitHub token for PR reviews (empty = reviews off) |
| `GITHUB_TOKENS` | empty | Per-owner tokens: `owner=token,owner2=token2` |
| `ALLOWED_REPOS` | empty | `owner/repo` list Elmo may review (empty = any repo the token can see) |

Elmo's personality and formatting rules are in the system prompt in [`src/claude.ts`](src/claude.ts).

## Notes

- Elmo only sees channels it has been invited to.
- Message text from the channel is sent to the Anthropic API. Check that this fits your workspace's data policy.
- Refusal fallback is on: if Claude's safety classifier declines a request, the API retries it on a
  fallback model in the same call (not available for Haiku models). To turn it off, edit `refusalFallback()` in `src/claude.ts`.

## Project layout

| File | What it does |
|---|---|
| `src/index.ts` | Starts the Slack app and handles `app_mention` and direct messages |
| `src/slack-context.ts` | Fetches the recent messages and turns Slack markup into readable text |
| `src/claude.ts` | System prompts, and sends chat and PR reviews to Claude or Ollama |
| `personality.md` | How Elmo talks in chat replies |
| `src/personality.ts` | Adds `personality.md` to the chat system prompt |
| `src/ollama.ts` | Calls a local Ollama model |
| `src/github.ts` | Finds PR links and fetches the PR from GitHub |
| `src/config.ts` | Reads settings from the environment |
