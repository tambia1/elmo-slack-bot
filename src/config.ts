function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable ${name}. See .env.example.`);
  }
  return value;
}

function positiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive whole number, got "${raw}".`);
  }
  return value;
}

const aiProvider = (process.env.AI_PROVIDER || "claude").trim().toLowerCase();
if (aiProvider !== "claude" && aiProvider !== "ollama") {
  throw new Error(`AI_PROVIDER must be "claude" or "ollama", got "${aiProvider}".`);
}

export const config = {
  slackBotToken: required("SLACK_BOT_TOKEN"),
  slackAppToken: required("SLACK_APP_TOKEN"),
  contextMessages: positiveInt("CONTEXT_MESSAGES", 20),
  replyInThread: (process.env.REPLY_IN_THREAD ?? "true").toLowerCase() !== "false",

  // Which AI answers: "claude" (Anthropic API) or "ollama" (local models).
  aiProvider: aiProvider as "claude" | "ollama",

  // --- Claude ---
  // The Anthropic SDK reads ANTHROPIC_API_KEY itself; we only check it is present when Claude is used.
  anthropicApiKey: aiProvider === "claude" ? required("ANTHROPIC_API_KEY") : process.env.ANTHROPIC_API_KEY,
  claudeModel: process.env.CLAUDE_MODEL || "claude-haiku-5-5",

  // --- Ollama ---
  ollamaUrl: (process.env.OLLAMA_URL || "http://localhost:11434").replace(/\/+$/, ""),
  ollamaModel: aiProvider === "ollama" ? required("OLLAMA_MODEL") : process.env.OLLAMA_MODEL || "",
  // Optional bigger model for PR reviews; empty = use OLLAMA_MODEL.
  ollamaReviewModel: process.env.OLLAMA_REVIEW_MODEL || process.env.OLLAMA_MODEL || "",
  // How many tokens the model can read at once. Ollama's own default is small and silently cuts off long input.
  ollamaContext: positiveInt("OLLAMA_CONTEXT", 32768),
  // Let thinking models reason before answering. Better answers, but often 5-10x slower on a local machine.
  ollamaThink: (process.env.OLLAMA_THINK ?? "false").toLowerCase() === "true",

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
