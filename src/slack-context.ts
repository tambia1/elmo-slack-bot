import type { WebClient } from "@slack/web-api";
import { bot } from "./bot.js";

export interface ChatLine {
  author: string;
  text: string;
  ts: string;
  isSelf: boolean;
}

/** Caches user ID -> display name so we don't call users.info for every message. */
const nameCache = new Map<string, string>();

async function userName(client: WebClient, userId: string): Promise<string> {
  const cached = nameCache.get(userId);
  if (cached) return cached;
  try {
    const res = await client.users.info({ user: userId });
    const name =
      res.user?.profile?.display_name ||
      res.user?.profile?.real_name ||
      res.user?.name ||
      userId;
    nameCache.set(userId, name);
    return name;
  } catch {
    return userId;
  }
}

/** Turns Slack markup like <@U123> and <#C123|general> into readable text. */
async function humanize(client: WebClient, text: string, botUserId: string): Promise<string> {
  const ids = [...new Set([...text.matchAll(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g)].map((m) => m[1]))];
  const names = new Map<string, string>();
  for (const id of ids) {
    names.set(id, id === botUserId ? bot.name : await userName(client, id));
  }
  return text
    .replace(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g, (_, id: string) => `@${names.get(id) ?? id}`)
    .replace(/<#[A-Z0-9]+\|([^>]*)>/g, "#$1")
    .replace(/<!(here|channel|everyone)>/g, "@$1")
    .replace(/<(https?:[^|>]+)\|([^>]+)>/g, "$2 ($1)")
    .replace(/<(https?:[^>]+)>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

interface RawMessage {
  ts?: string;
  user?: string;
  bot_id?: string;
  username?: string;
  text?: string;
  subtype?: string;
}

/**
 * Returns the mention message plus up to `limit` messages before it, oldest first.
 * Inside a thread it reads the thread; otherwise it reads the channel.
 */
export async function fetchContext(opts: {
  client: WebClient;
  channel: string;
  mentionTs: string;
  threadTs?: string;
  limit: number;
  botUserId: string;
  botId?: string;
}): Promise<ChatLine[]> {
  const { client, channel, mentionTs, threadTs, limit, botUserId, botId } = opts;

  let raw: RawMessage[];
  if (threadTs) {
    // conversations.replies returns oldest first; page through to the end of the thread.
    raw = [];
    let cursor: string | undefined;
    do {
      const res = await client.conversations.replies({
        channel,
        ts: threadTs,
        latest: mentionTs,
        inclusive: true,
        limit: 200,
        cursor,
      });
      raw.push(...((res.messages ?? []) as RawMessage[]));
      cursor = res.response_metadata?.next_cursor || undefined;
    } while (cursor);
    raw = raw.filter((m) => m.ts && Number(m.ts) <= Number(mentionTs)).slice(-(limit + 1));
  } else {
    // conversations.history returns newest first.
    const res = await client.conversations.history({
      channel,
      latest: mentionTs,
      inclusive: true,
      limit: limit + 1,
    });
    raw = ((res.messages ?? []) as RawMessage[]).reverse();
  }

  const lines: ChatLine[] = [];
  for (const m of raw) {
    if (!m.ts || !m.text) continue;
    // Skip join/leave notices and similar system messages.
    if (m.subtype && !["bot_message", "thread_broadcast", "file_share", "me_message"].includes(m.subtype)) {
      continue;
    }
    const isSelf = m.user === botUserId || (!!botId && m.bot_id === botId);
    const author = isSelf
      ? bot.name
      : m.user
        ? await userName(client, m.user)
        : (m.username ?? "a bot");
    lines.push({ author, text: await humanize(client, m.text, botUserId), ts: m.ts, isSelf });
  }
  return lines;
}
