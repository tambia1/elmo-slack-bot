import { Octokit } from "@octokit/rest";
import { config } from "./config.js";

export interface PullRequestRef {
  owner: string;
  repo: string;
  number: number;
  url: string;
}

/** Finds the first GitHub pull request link in a Slack message (raw or <url|label> form). */
export function findPullRequestLink(text: string): PullRequestRef | undefined {
  const m = text.match(/https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/i);
  if (!m) return undefined;
  return { owner: m[1], repo: m[2], number: Number(m[3]), url: m[0] };
}

export function isRepoAllowed(pr: PullRequestRef): boolean {
  if (config.allowedRepos.length === 0) return true;
  return config.allowedRepos.includes(`${pr.owner}/${pr.repo}`.toLowerCase());
}

export function tokenFor(owner: string): string | undefined {
  return config.githubTokensByOwner.get(owner.toLowerCase()) ?? config.githubToken;
}

// Limits so a huge PR doesn't produce a huge (and expensive) request.
const MAX_FULL_FILE_CHARS = 60_000; // skip full contents of files bigger than this
const MAX_TOTAL_FULL_FILE_CHARS = 400_000; // stop adding full files after this much
const MAX_FILES = 300;

/** Fetches everything Claude needs to review a PR, formatted as one text document. */
export async function fetchPullRequestForReview(pr: PullRequestRef, token: string): Promise<string> {
  const octokit = new Octokit({ auth: token, userAgent: "elmo-slack-bot" });
  const { owner, repo, number } = pr;

  const { data: info } = await octokit.rest.pulls.get({ owner, repo, pull_number: number });
  const files = (
    await octokit.paginate(octokit.rest.pulls.listFiles, { owner, repo, pull_number: number, per_page: 100 })
  ).slice(0, MAX_FILES);

  const parts: string[] = [];
  parts.push(
    `<pull_request repo="${owner}/${repo}" number="${number}">`,
    `Title: ${info.title}`,
    `Author: ${info.user?.login ?? "unknown"}`,
    `Branch: ${info.head.ref} -> ${info.base.ref}`,
    `Changes: ${info.changed_files} files, +${info.additions} -${info.deletions}`,
    "",
    "Description:",
    info.body?.trim() || "(no description)",
    "</pull_request>",
  );

  parts.push("", "<diff>");
  for (const f of files) {
    parts.push(`--- ${f.filename} (${f.status}, +${f.additions} -${f.deletions})`);
    parts.push(f.patch ?? "(no textual diff: binary or too large)");
    parts.push("");
  }
  parts.push("</diff>");

  // Full versions of changed files (at the PR's head commit) give Claude the surrounding code.
  parts.push("", "<changed_files_full>");
  let total = 0;
  const skipped: string[] = [];
  for (const f of files) {
    if (f.status === "removed" || !f.patch) continue;
    try {
      const res = await octokit.rest.repos.getContent({
        owner: info.head.repo?.owner.login ?? owner,
        repo: info.head.repo?.name ?? repo,
        path: f.filename,
        ref: info.head.sha,
        mediaType: { format: "raw" },
      });
      const content = res.data as unknown as string;
      if (typeof content !== "string" || content.length > MAX_FULL_FILE_CHARS || total + content.length > MAX_TOTAL_FULL_FILE_CHARS) {
        skipped.push(f.filename);
        continue;
      }
      total += content.length;
      parts.push(`<file path="${f.filename}">`, content, "</file>");
    } catch {
      skipped.push(f.filename);
    }
  }
  if (skipped.length) parts.push(`(Full contents not included for: ${skipped.join(", ")})`);
  parts.push("</changed_files_full>");

  return parts.join("\n");
}
