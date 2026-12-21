import { readFile } from "node:fs/promises";

// Next to package.json; resolves the same from src/ (dev) and dist/ (production).
const PERSONALITY_FILE = new URL("../personality.md", import.meta.url);

/**
 * Adds personality.md to a system prompt. Read on every question, so edits apply without a restart.
 * If the file is missing, empty or unreadable, the prompt is returned unchanged.
 */
export async function withPersonality(systemPrompt: string): Promise<string> {
  let personality = "";
  try {
    personality = (await readFile(PERSONALITY_FILE, "utf8")).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error(`Could not read personality.md: ${String(error)}`);
    }
  }
  if (!personality) return systemPrompt;
  return `${systemPrompt}

Your personality (the rules above win if they conflict with it):
${personality}`;
}
