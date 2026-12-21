import Anthropic from "@anthropic-ai/sdk";
import { RequestError } from "@octokit/request-error";
import { App, type Logger, LogLevel } from "@slack/bolt";
import type { WebClient } from "@slack/web-api";
import { bot } from "./bot.js";
import { askAI, reviewPullRequest } from "./claude.js";
import { config } from "./config.js";
import { fetchPullRequestForReview, findPullRequestLink, isRepoAllowed, tokenFor } from "./github.js";
import { OllamaError, unloadOllamaModels } from "./ollama.js";
import { registerModels, releaseModels } from "./running-bots.js";
import { fetchContext } from "./slack-context.js";

// Slack rejects messages longer than this.
const SLACK_MAX_CHARS = 39_000;

const app = new App({
  token: config.slackBotToken,
  appToken: config.slackAppToken,
  socketMode: true, // no public URL needed
  logLevel: LogLevel.INFO,
});

/** A message the bot should answer: an @mention in a channel, or a direct message. */
interface Question {
  channel: string;
  ts: string;
  threadTs?: string;
  text: string;
  /** Where to post the reply (undefined = top level of the conversation). */
  replyThreadTs?: string;
}

app.event("app_mention", async ({ event, client, context, logger }) => {
  await answer(
    {
      channel: event.channel,
      ts: event.ts,
      threadTs: event.thread_ts,
      text: event.text,
      // Reply in a thread under the mention (or keep going in the existing thread).
      replyThreadTs: config.replyInThread ? (event.thread_ts ?? event.ts) : event.thread_ts,
    },
    { client, logger, botUserId: context.botUserId ?? "", botId: context.botId },
  );
});

// Direct messages: every message a person sends the bot in its DM is a question, no @mention needed.
app.message(async ({ message, client, context, logger }) => {
  if (message.channel_type !== "im") return;
  // Ignore edits, deletions, and bot messages (including the bot's own replies).
  if (message.subtype !== undefined || ("bot_id" in message && message.bot_id)) return;
  if (!message.text) return;

  await answer(
    {
      channel: message.channel,
      ts: message.ts,
      threadTs: message.thread_ts,
      text: message.text,
      // A DM is already a private conversation, so reply inline unless the person wrote in a thread.
      replyThreadTs: message.thread_ts,
    },
    { client, logger, botUserId: context.botUserId ?? "", botId: context.botId },
  );
});

async function answer(
  question: Question,
  { client, logger, botUserId, botId }: { client: WebClient; logger: Logger; botUserId: string; botId?: string },
) {
  const threadTs = question.replyThreadTs;
  const pr = findPullRequestLink(question.text);
  const started = Date.now();
  const time = new Date().toLocaleTimeString();
  console.log(`\n[${time}] ${pr ? "PR review" : "Question"} in ${question.channel}: ${oneLine(question.text)}`);

  // Post a placeholder right away so people know the bot is on it; we edit it with the answer.
  const placeholder = await client.chat.postMessage({
    channel: question.channel,
    thread_ts: threadTs,
    text: pr ? `_${bot.name} is reviewing ${pr.owner}/${pr.repo}#${pr.number}..._` : `_${bot.name} is thinking..._`,
  });

  const finish = async (text: string) => {
    console.log(`[replied after ${((Date.now() - started) / 1000).toFixed(1)}s, ${text.length} chars]`);
    if (text.length > SLACK_MAX_CHARS) text = `${text.slice(0, SLACK_MAX_CHARS)}\n\n_(cut off: too long for Slack)_`;
    if (placeholder.ts) {
      await client.chat.update({ channel: question.channel, ts: placeholder.ts, text });
    } else {
      await client.chat.postMessage({ channel: question.channel, thread_ts: threadTs, text });
    }
  };

  try {
    const lines = await fetchContext({
      client,
      channel: question.channel,
      mentionTs: question.ts,
      threadTs: question.threadTs,
      limit: config.contextMessages,
      botUserId,
      botId,
    });
    // Don't show Claude our own "thinking..." placeholder.
    const transcript = lines.filter((l) => l.ts !== placeholder.ts);

    if (!pr) {
      await finish(await askAI(transcript));
      return;
    }

    // --- PR review ---
    const repoName = `${pr.owner}/${pr.repo}`;
    if (!isRepoAllowed(pr)) {
      await finish(`Sorry, I'm not set up to review PRs in \`${repoName}\`.`);
      return;
    }
    const token = tokenFor(pr.owner);
    if (!token) {
      await finish(`I don't have a GitHub token for \`${pr.owner}\`, so I can't read that PR.`);
      return;
    }

    let prDocument: string;
    try {
      prDocument = await fetchPullRequestForReview(pr, token);
    } catch (error) {
      logger.error("Failed to fetch PR from GitHub", error);
      if (
        error instanceof RequestError &&
        (error.status === 403 || error.status === 429) &&
        error.response?.headers["x-ratelimit-remaining"] === "0"
      ) {
        await finish("GitHub says I've made too many requests. Please try again in a few minutes.");
      } else if (error instanceof RequestError && (error.status === 404 || error.status === 403)) {
        await finish(
          `I can't see that PR. My GitHub token probably doesn't have access to \`${repoName}\`.`,
        );
      } else if (error instanceof RequestError && error.status === 401) {
        await finish("My GitHub token isn't working (expired or revoked?). Ask whoever runs me to check it.");
      } else {
        await finish("Sorry, I couldn't load that PR from GitHub. Please try again.");
      }
      return;
    }

    const review = await reviewPullRequest(prDocument, transcript);
    await finish(`*Review of <${pr.url}|${repoName}#${pr.number}>*\n\n${review}`);
  } catch (error) {
    logger.error("Failed to answer message", error);
    let message = "Sorry, something went wrong while I was thinking. Please try again.";
    if (error instanceof OllamaError) {
      message = error.userMessage;
    } else if (
      error instanceof Anthropic.BadRequestError &&
      // The API has no error code for this case, only the message text.
      /credit balance/i.test(error.message)
    ) {
      message = "I'm running low on energy, I need more Claude API credits...";
    } else if (error instanceof Anthropic.RateLimitError) {
      message = "I'm getting too many questions right now. Try again in a minute.";
    } else if (error instanceof Anthropic.AuthenticationError) {
      message = "My Claude API key isn't working. Ask whoever runs me to check it.";
    }
    await finish(message).catch((e) => logger.error("Failed to post error message", e));
  }
}

/** Shortens a message for the log: one line, at most 200 characters. */
function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 200 ? `${flat.slice(0, 200)}...` : flat;
}

await app.start();
const ollamaModels = [...new Set([config.ollamaModel, config.ollamaReviewModel])];
if (config.aiProvider === "ollama") await registerModels(config.ollamaUrl, ollamaModels);
const aiDescription =
  config.aiProvider === "ollama"
    ? `ollama at ${config.ollamaUrl}, model ${config.ollamaModel}` +
      (config.ollamaReviewModel !== config.ollamaModel ? `, reviews with ${config.ollamaReviewModel}` : "") +
      `, context ${config.ollamaContext} tokens, thinking ${config.ollamaThink ? "on" : "off"}`
    : `claude, model ${config.claudeModel}`;
console.log(`${bot.name} is running (${aiDescription}, ${config.contextMessages} messages of context).`);
const githubOwners = [...config.githubTokensByOwner.keys()];
if (config.githubToken || githubOwners.length) {
  console.log(
    `PR reviews enabled${githubOwners.length ? ` (tokens for: ${githubOwners.join(", ")})` : ""}` +
      `${config.allowedRepos.length ? `, allowed repos: ${config.allowedRepos.join(", ")}` : ", any repo the token can see"}.`,
  );
} else {
  console.log("PR reviews disabled (no GITHUB_TOKEN set).");
}

// On Ctrl+C or a stop signal, free the memory Ollama holds for this bot's models before exiting,
// unless another running bot still uses them.
let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n${signal} received, ${bot.name} is stopping...`);
  await app.stop().catch(() => {});
  if (config.aiProvider === "ollama") {
    await unloadOllamaModels(await releaseModels(config.ollamaUrl, ollamaModels));
  }
  process.exit(0);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => void shutdown(signal));
}
