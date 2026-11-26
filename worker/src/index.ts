// Web UI for the weekly games poll: drag games between the poll and the
// backlog, reorder them, add, rename, delete. The bot reads the poll from
// GET /api/poll when it posts it.

import { add, EditError, get, list, MAX_ACTIVE, MAX_NAME_CHARS, remove, setPoll, update } from "./db";
import { CustomEmoji, EmojiError, parseEmoji } from "./emoji";
import { page } from "./ui";

export interface Env {
  DB: D1Database;
  ADMIN_PASSWORD: string;
  BOT_API_TOKEN: string;
  DISCORD_TOKEN?: string;
  GUILD_ID?: string;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const error = (message: string, status: number) => json({ error: message }, status);

/** Constant-time string comparison, so the password can't be guessed byte by byte. */
function safeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

function isAdmin(req: Request, env: Env): boolean {
  if (!env.ADMIN_PASSWORD) return false;
  const m = /^Basic (.+)$/i.exec(req.headers.get("authorization") ?? "");
  if (!m) return false;
  let decoded: string;
  try {
    decoded = atob(m[1]);
  } catch {
    return false;
  }
  return safeEqual(decoded.slice(decoded.indexOf(":") + 1), env.ADMIN_PASSWORD);
}

function isBot(req: Request, env: Env): boolean {
  if (!env.BOT_API_TOKEN) return false;
  const m = /^Bearer (.+)$/i.exec(req.headers.get("authorization") ?? "");
  return !!m && safeEqual(m[1], env.BOT_API_TOKEN);
}

const challenge = () =>
  new Response("Password required", {
    status: 401,
    headers: { "www-authenticate": 'Basic realm="WAN Party poll", charset="UTF-8"' },
  });

// The server's custom emoji, cached per isolate for a few minutes.
let emojiCache: { at: number; emoji: CustomEmoji[] } | null = null;

async function customEmoji(env: Env): Promise<CustomEmoji[] | null> {
  if (!env.DISCORD_TOKEN || !env.GUILD_ID) return null;
  if (emojiCache && Date.now() - emojiCache.at < 5 * 60_000) return emojiCache.emoji;
  try {
    const resp = await fetch(`https://discord.com/api/v10/guilds/${env.GUILD_ID}/emojis`, {
      headers: { authorization: `Bot ${env.DISCORD_TOKEN}` },
    });
    if (!resp.ok) throw new Error(`discord returned ${resp.status}`);
    const raw = (await resp.json()) as { id: string; name: string; animated?: boolean }[];
    const emoji = raw.map((e) => ({ id: e.id, name: e.name, animated: !!e.animated }));
    emojiCache = { at: Date.now(), emoji };
    return emoji;
  } catch (e) {
    console.log(`couldn't fetch server emoji: ${e}`);
    return emojiCache?.emoji ?? null;
  }
}

async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    if (b && typeof b === "object" && !Array.isArray(b)) return b as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new EditError("expected a JSON object");
}

async function state(env: Env) {
  const [games, emoji] = await Promise.all([list(env.DB), customEmoji(env)]);
  return { ...games, customEmoji: emoji ?? [], maxActive: MAX_ACTIVE, maxNameChars: MAX_NAME_CHARS };
}

async function route(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";

  // The bot's read-only endpoint: the games in the poll, in order.
  if (path === "/api/poll" && req.method === "GET") {
    if (!isBot(req, env) && !isAdmin(req, env)) return error("unauthorized", 401);
    const { active } = await list(env.DB);
    return json({ options: active.map(({ name, emoji }) => ({ name, emoji })) });
  }

  if (!isAdmin(req, env)) return challenge();

  if (path === "/" && req.method === "GET") {
    return new Response(page(), {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy":
          "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
          "img-src https://cdn.discordapp.com; connect-src 'self'; frame-ancestors 'none'",
      },
    });
  }

  if (!path.startsWith("/api/")) return error("not found", 404);

  // Browsers send basic-auth credentials with cross-site requests too, so refuse
  // writes that don't come from this page. (Requiring a JSON body already forces
  // a CORS preflight, which is never answered; this is belt and braces.)
  if (req.method !== "GET") {
    const origin = req.headers.get("origin");
    if (origin && origin !== url.origin) return error("cross-site request refused", 403);
    if (req.method !== "DELETE" && !req.headers.get("content-type")?.startsWith("application/json")) {
      return error("expected application/json", 415);
    }
  }

  if (path === "/api/options") {
    if (req.method === "GET") return json(await state(env));
    if (req.method === "POST") {
      const b = await body(req);
      const emoji = parseEmoji(String(b.emoji ?? ""), await customEmoji(env));
      const created = await add(env.DB, b.name, emoji);
      return json({ created, ...(await state(env)) }, 201);
    }
  }

  if (path === "/api/poll" && req.method === "PUT") {
    const b = await body(req);
    await setPoll(env.DB, b.ids);
    return json(await state(env));
  }

  const one = /^\/api\/options\/(\d+)$/.exec(path);
  if (one) {
    const id = Number(one[1]);
    if (req.method === "PATCH") {
      const b = await body(req);
      // Omitting `emoji` keeps the current one (the page omits it when unchanged).
      const emoji =
        b.emoji === undefined
          ? (await get(env.DB, id)).emoji
          : parseEmoji(String(b.emoji), await customEmoji(env));
      await update(env.DB, id, b.name, emoji);
      return json(await state(env));
    }
    if (req.method === "DELETE") {
      await remove(env.DB, id);
      return json(await state(env));
    }
  }

  return error("not found", 404);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    try {
      return await route(req, env);
    } catch (e) {
      if (e instanceof EditError) return error(e.message, e.status);
      if (e instanceof EmojiError) return error(e.message, 400);
      console.log(`error handling ${req.method} ${req.url}: ${e}`);
      return error("something went wrong", 500);
    }
  },
} satisfies ExportedHandler<Env>;
