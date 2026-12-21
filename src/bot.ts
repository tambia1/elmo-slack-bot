import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Next to package.json; resolves the same from src/ (dev) and dist/ (production).
const BOTS_DIR = new URL("../bots/", import.meta.url);
const DEFAULT_BOT = "elmo";

/** The bot to run: `npm run dev grover` runs bots/grover. */
const id = (process.argv[2] || DEFAULT_BOT).toLowerCase();

const available = readdirSync(BOTS_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);
if (!available.includes(id)) {
  throw new Error(`There is no bot called "${id}". Bots in the bots folder: ${available.join(", ")}.`);
}

const dir = new URL(`${id}/`, BOTS_DIR);
const envFile = fileURLToPath(new URL(".env", dir));
if (!existsSync(envFile)) {
  throw new Error(`Missing bots/${id}/.env. Copy .env.example to bots/${id}/.env and fill it in.`);
}
// Variables that are already set in the environment win over the file.
process.loadEnvFile(envFile);

export const bot = {
  /** Folder name under bots/, e.g. "grover". */
  id,
  /** The name people see and the bot calls itself. */
  name: process.env.BOT_NAME?.trim() || id[0].toUpperCase() + id.slice(1),
  personalityFile: new URL("personality.md", dir),
};
