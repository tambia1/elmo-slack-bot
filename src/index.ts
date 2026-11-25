import Anthropic from "@anthropic-ai/sdk";
import { RequestError } from "@octokit/request-error";
import { App, LogLevel } from "@slack/bolt";
import { askClaude, reviewPullRequest } from "./claude.js";
import { config } from "./config.js";
import { fetchPullRequestForReview, findPullRequestLink, isRepoAllowed, tokenFor } from "./github.js";
import { fetchContext } from "./slack-context.js";

// Slack rejects messages longer than this.
const SLACK_MAX_CHARS = 39_000;

const app = new App({
  token: config.slackBotToken,
  appToken: config.slackAppToken,
  socketMode: true, // no public URL needed
  logLevel: LogLevel.INFO,
});

app.event("app_mention", async ({ event, client, context, logger }) => {
  // Reply in a thread under the mention (or keep going in the existing thread).
  const threadTs = config.replyInThread ? (event.thread_ts ?? event.ts) : event.thread_ts;
  const pr = findPullRequestLink(event.text);

  // Post a placeholder right away so people know Elmo is on it; we edit it with the answer.
  const placeholder = await client.chat.postMessage({
    channel: event.channel,
    thread_ts: threadTs,
    text: pr ? `_Elmo is reviewing ${pr.owner}/${pr.repo}#${pr.number}..._` : "_Elmo is thinking..._",
  });

  const finish = async (text: string) => {
    if (text.length > SLACK_MAX_CHARS) text = `${text.slice(0, SLACK_MAX_CHARS)}\n\n_(cut off: too long for Slack)_`;
    if (placeholder.ts) {
      await client.chat.update({ channel: event.channel, ts: placeholder.ts, text });
    } else {
      await client.chat.postMessage({ channel: event.channel, thread_ts: threadTs, text });
    }
  };

  try {
    const lines = await fetchContext({
      client,
      channel: event.channel,
      mentionTs: event.ts,
      threadTs: event.thread_ts,
      limit: config.contextMessages,
      botUserId: context.botUserId ?? "",
      botId: context.botId,
    });
    // Don't show Claude our own "thinking..." placeholder.
    const transcript = lines.filter((l) => l.ts !== placeholder.ts);

    if (!pr) {
      await finish(await askClaude(transcript));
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
    logger.error("Failed to answer mention", error);
    let message = "Sorry, something went wrong while I was thinking. Please try again.";
    if (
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
});

await app.start();
console.log(`Elmo is running (model ${config.claudeModel}, ${config.contextMessages} messages of context).`);
const githubOwners = [...config.githubTokensByOwner.keys()];
if (config.githubToken || githubOwners.length) {
  console.log(
    `PR reviews enabled${githubOwners.length ? ` (tokens for: ${githubOwners.join(", ")})` : ""}` +
      `${config.allowedRepos.length ? `, allowed repos: ${config.allowedRepos.join(", ")}` : ", any repo the token can see"}.`,
  );
} else {
  console.log("PR reviews disabled (no GITHUB_TOKEN set).");
}
