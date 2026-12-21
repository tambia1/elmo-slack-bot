import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";

// Each running bot on Ollama keeps a small file here, so bots can tell which models the others use.
const RUN_DIR = new URL("../.run/", import.meta.url);
const ownFile = new URL(`${process.pid}.json`, RUN_DIR);

/** Records which Ollama models this bot uses while it runs. */
export async function registerModels(url: string, models: string[]): Promise<void> {
  try {
    await mkdir(RUN_DIR, { recursive: true });
    await writeFile(ownFile, JSON.stringify({ url, models }));
  } catch (error) {
    console.error(`Could not record the models in use: ${String(error)}`);
  }
}

/**
 * Removes this bot's record and returns its models that no other running bot uses.
 * The record goes first, so when all bots stop together the last one still unloads the model.
 */
export async function releaseModels(url: string, models: string[]): Promise<string[]> {
  await rm(ownFile, { force: true }).catch(() => {});
  const inUse = new Set<string>();
  for (const file of await readdir(RUN_DIR).catch(() => [])) {
    const pid = Number(file.replace(/\.json$/, ""));
    if (!Number.isInteger(pid) || pid <= 0) continue;
    if (!isRunning(pid)) {
      // Left behind by a bot that was force-killed.
      await rm(new URL(file, RUN_DIR), { force: true }).catch(() => {});
      continue;
    }
    try {
      const other = JSON.parse(await readFile(new URL(file, RUN_DIR), "utf8")) as { url: string; models: string[] };
      if (other.url === url) other.models.forEach((m) => inUse.add(m));
    } catch {
      // The other bot stopped or was writing its file just now; treat it as not using anything.
    }
  }
  return models.filter((m) => !inUse.has(m));
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0); // signal 0 only checks that the process exists
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
