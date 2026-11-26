// Turn what someone typed into the emoji box into what's stored: a unicode
// emoji, a server custom-emoji name, or "" for none. Same rules the old Discord
// panel used, so the bot's `is_emoji` (non-ASCII = unicode) still holds.
import emojiData from "../../data/emoji.json";

const SHORTCODES = new Map<string, string>();
for (const group of Object.values(emojiData as Record<string, Record<string, string>>)) {
  for (const [name, emoji] of Object.entries(group)) SHORTCODES.set(name, emoji);
}

/** Without variation selectors, so "⛰" and "⛰️" compare equal. */
const stripVs = (s: string) => s.replaceAll("\uFE0F", "");
const KNOWN_UNICODE = new Set([...SHORTCODES.values()].map(stripVs));

export interface CustomEmoji {
  id: string;
  name: string;
  animated: boolean;
}

export class EmojiError extends Error {}

/**
 * `custom` is the server's custom emoji, or null when they're unknown (no
 * DISCORD_TOKEN/GUILD_ID configured), in which case any plain name is accepted.
 */
export function parseEmoji(input: string, custom: CustomEmoji[] | null): string {
  input = input.trim();
  if (!input) return "";

  const findCustom = (name: string): string | null => {
    if (!custom) return /^\w{2,32}$/.test(name) ? name : null;
    return (
      custom.find((c) => c.name === name)?.name ??
      custom.find((c) => c.name.toLowerCase() === name.toLowerCase())?.name ??
      null
    );
  };

  // A pasted custom emoji: <:name:id> or <a:name:id>.
  const pasted = /^<a?:(\w+):\d+>$/.exec(input);
  if (pasted) {
    const found = findCustom(pasted[1]);
    if (found) return found;
    throw new EmojiError(`${pasted[1]} isn't an emoji on this server`);
  }

  if (!/^[\x00-\x7f]*$/.test(input)) {
    if (KNOWN_UNICODE.has(stripVs(input))) return input;
    throw new EmojiError(
      `"${input}" isn't a single emoji I recognise. Use one emoji, a :shortcode:, or a server emoji name`,
    );
  }

  const name = input.replace(/^:+|:+$/g, "");
  if (custom) {
    const found = findCustom(name);
    if (found) return found;
  }
  const unicode = SHORTCODES.get(name.toLowerCase());
  if (unicode) return unicode;
  if (!custom) {
    const found = findCustom(name);
    if (found) return found;
  }
  throw new EmojiError(`no server emoji or :shortcode: called "${name}"`);
}
