import { config } from "./config.js";

// Live console output so you can watch the model write. Colours only when printing to a real terminal.
const color = process.stdout.isTTY;
const dim = (s: string) => (color ? `\x1b[2m${s}\x1b[22m` : s);
const write = (s: string) => process.stdout.write(s);

/** A problem talking to Ollama, with a message that is safe to show in Slack. */
export class OllamaError extends Error {
  constructor(
    message: string,
    readonly userMessage: string,
  ) {
    super(message);
    this.name = "OllamaError";
  }
}

export interface OllamaResult {
  text: string;
  /** True if the model stopped because it hit its output limit. */
  truncated: boolean;
}

/** Models that rejected the `think` option (they aren't thinking models); we stop sending it to them. */
const noThinkSupport = new Set<string>();

/**
 * Sends one system + user message to a local Ollama model and returns the reply.
 * Uses Ollama's native /api/chat (not the OpenAI-compatible one) so we can set num_ctx.
 * Streams the response: Node's fetch gives up if no response headers arrive within 5 minutes,
 * and a long local generation can take longer than that.
 */
export async function ollamaChat(opts: {
  model: string;
  system: string;
  user: string;
  maxTokens: number;
}): Promise<OllamaResult> {
  const send = async (withThink: boolean) => {
    try {
      return await fetch(`${config.ollamaUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: opts.model,
          stream: true,
          keep_alive: config.ollamaKeepAlive,
          ...(withThink ? { think: config.ollamaThink } : {}),
          messages: [
            { role: "system", content: opts.system },
            { role: "user", content: opts.user },
          ],
          options: { num_ctx: config.ollamaContext, num_predict: opts.maxTokens },
        }),
      });
    } catch (error) {
      throw new OllamaError(
        `Could not reach Ollama at ${config.ollamaUrl}: ${String(error)}`,
        "I can't reach my local AI (Ollama). Is it running?",
      );
    }
  };

  let res = await send(!noThinkSupport.has(opts.model));
  if (res.status === 400 && !noThinkSupport.has(opts.model)) {
    const body = await res.text().catch(() => "");
    if (!/think/i.test(body)) {
      throw new OllamaError(`Ollama returned 400: ${body}`, "My local AI (Ollama) returned an error.");
    }
    noThinkSupport.add(opts.model);
    res = await send(false);
  }

  if (!res.ok || !res.body) {
    const body = await res.text().catch(() => "");
    if (res.status === 404 && /not found/i.test(body)) {
      throw new OllamaError(
        `Ollama model "${opts.model}" not found: ${body}`,
        `My local model \`${opts.model}\` isn't installed. Run \`ollama pull ${opts.model}\` or check OLLAMA_MODEL.`,
      );
    }
    throw new OllamaError(`Ollama returned ${res.status}: ${body}`, "My local AI (Ollama) returned an error.");
  }

  // The stream is newline-delimited JSON, one object per chunk.
  let text = "";
  let thinking = false;
  let doneReason: string | undefined;
  write(dim(`--- ${opts.model} is writing ---`) + "\n");
  let buffer = "";
  const decoder = new TextDecoder();
  const handleLine = (line: string) => {
    if (!line.trim()) return;
    const chunk = JSON.parse(line) as {
      message?: { content?: string; thinking?: string };
      done?: boolean;
      done_reason?: string;
      error?: string;
    };
    if (chunk.error) {
      throw new OllamaError(`Ollama error: ${chunk.error}`, "My local AI (Ollama) returned an error.");
    }
    // Thinking is printed to the console only, never posted to Slack.
    const thought = chunk.message?.thinking ?? "";
    if (thought) {
      if (!thinking) write(dim("[thinking] "));
      thinking = true;
      write(dim(thought));
    }
    const content = chunk.message?.content ?? "";
    if (content) {
      if (thinking) write("\n" + dim("[answer] ") + "\n");
      thinking = false;
      write(content);
      text += content;
    }
    if (chunk.done) doneReason = chunk.done_reason;
  };

  for await (const piece of res.body) {
    buffer += decoder.decode(piece, { stream: true });
    let newline: number;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      handleLine(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
    }
  }
  handleLine(buffer + decoder.decode());
  write("\n" + dim(`--- done${doneReason ? ` (${doneReason})` : ""} ---`) + "\n");

  // Some models put their reasoning inline in <think> tags; that isn't meant for Slack.
  text = text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  return { text, truncated: doneReason === "length" };
}

/**
 * Frees the memory held by Elmo's models: asks Ollama to unload each of them that is loaded right now.
 * Models Elmo doesn't use are left alone. Never throws; used on shutdown.
 */
export async function unloadOllamaModels(models: string[]): Promise<void> {
  const wanted = new Set(models.filter(Boolean));
  try {
    const res = await fetch(`${config.ollamaUrl}/api/ps`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return;
    const { models: loaded = [] } = (await res.json()) as { models?: { name: string }[] };
    // Only unload models that are loaded: asking Ollama to unload one that isn't would load it first.
    const toUnload = loaded.map((m) => m.name).filter((name) => wanted.has(name));
    await Promise.all(
      toUnload.map(async (model) => {
        await fetch(`${config.ollamaUrl}/api/generate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model, keep_alive: 0 }),
          signal: AbortSignal.timeout(5000),
        });
        console.log(`Unloaded ${model} from Ollama.`);
      }),
    );
  } catch (error) {
    console.error(`Could not unload models from Ollama: ${String(error)}`);
  }
}
