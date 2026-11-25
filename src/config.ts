function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable ${name}. See .env.example.`);
  }
  return value;
}

export const config = {
  slackBotToken: required("SLACK_BOT_TOKEN"),
  slackAppToken: required("SLACK_APP_TOKEN"),
  // The Anthropic SDK reads ANTHROPIC_API_KEY itself; we only check it is present.
  anthropicApiKey: required("ANTHROPIC_API_KEY"),
  contextMessages: Number(process.env.CONTEXT_MESSAGES ?? 20),
  claudeModel: process.env.CLAUDE_MODEL || "claude-haiku-5-5",
  replyInThread: (process.env.REPLY_IN_THREAD ?? "true").toLowerCase() !== "false",

  // --- GitHub PR reviews (optional) ---
  // One token that covers all your repos (they must share one owner for a fine-grained token).
  githubToken: process.env.GITHUB_TOKEN || undefined,
  // Per-owner tokens for repos under different owners: "my-org=github_pat_aaa,my-name=github_pat_bbb"
  githubTokensByOwner: parsePairs(process.env.GITHUB_TOKENS),
  // Only review PRs from these repos ("owner/repo", comma-separated). Empty = any repo the token can see.
  allowedRepos: (process.env.ALLOWED_REPOS ?? "")
    .split(",")
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean),
};

function parsePairs(value: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  for (const pair of (value ?? "").split(",")) {
    const [owner, token] = pair.split("=").map((s) => s?.trim());
    if (owner && token) map.set(owner.toLowerCase(), token);
  }
  return map;
}
