// The `poll_options` table in D1. Each game is either in the poll (active,
// ordered by position) or in the backlog (sorted by name).

export const MAX_ACTIVE = 10; // Discord polls allow 10 answers.
export const MAX_NAME_CHARS = 55; // Discord's limit on a poll answer's text.

export interface PollOption {
  id: number;
  name: string;
  emoji: string;
  active: boolean;
}

interface Row {
  id: number;
  name: string;
  emoji: string;
  active: number;
}

export class EditError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

const toOption = (r: Row): PollOption => ({ ...r, active: r.active === 1 });

export async function list(db: D1Database): Promise<{ active: PollOption[]; backlog: PollOption[] }> {
  const [active, backlog] = await db.batch<Row>([
    db.prepare(
      "SELECT id, name, emoji, active FROM poll_options WHERE active = 1 ORDER BY position, id",
    ),
    db.prepare(
      "SELECT id, name, emoji, active FROM poll_options WHERE active = 0 ORDER BY name COLLATE NOCASE, id",
    ),
  ]);
  return { active: active.results.map(toOption), backlog: backlog.results.map(toOption) };
}

export async function get(db: D1Database, id: number): Promise<PollOption> {
  const row = await db
    .prepare("SELECT id, name, emoji, active FROM poll_options WHERE id = ?")
    .bind(id)
    .first<Row>();
  if (!row) throw new EditError("that game no longer exists", 404);
  return toOption(row);
}

function checkName(name: unknown): string {
  if (typeof name !== "string" || !name.trim()) throw new EditError("the name can't be empty");
  name = name.trim();
  if ([...(name as string)].length > MAX_NAME_CHARS) {
    throw new EditError(`names can be at most ${MAX_NAME_CHARS} characters (Discord's poll limit)`);
  }
  return name as string;
}

async function clash(db: D1Database, name: string, exceptId: number): Promise<void> {
  const row = await db
    .prepare("SELECT name FROM poll_options WHERE name = ? COLLATE NOCASE AND id != ?")
    .bind(name, exceptId)
    .first<{ name: string }>();
  if (row) throw new EditError(`there's already a game called ${row.name}`, 409);
}

/** D1 reports the UNIQUE constraint if two adds race past `clash`. */
function uniqueViolation(e: unknown, name: string): never {
  if (String(e).includes("UNIQUE")) throw new EditError(`there's already a game called ${name}`, 409);
  throw e;
}

/** Add a game: into the poll when there's room, otherwise the backlog. */
export async function add(db: D1Database, rawName: unknown, emoji: string): Promise<PollOption> {
  const name = checkName(rawName);
  await clash(db, name, -1);
  const row = await db
    .prepare(
      `INSERT INTO poll_options(name, emoji, active, position)
       SELECT ?1, ?2,
              (SELECT COUNT(*) FROM poll_options WHERE active = 1) < ?3,
              CASE WHEN (SELECT COUNT(*) FROM poll_options WHERE active = 1) < ?3
                   THEN (SELECT COALESCE(MAX(position) + 1, 0) FROM poll_options WHERE active = 1)
                   ELSE 0 END
       RETURNING id, name, emoji, active`,
    )
    .bind(name, emoji, MAX_ACTIVE)
    .first<Row>()
    .catch((e) => uniqueViolation(e, name));
  return toOption(row!);
}

/** Rename a game and/or change its emoji. */
export async function update(db: D1Database, id: number, rawName: unknown, emoji: string): Promise<void> {
  const name = checkName(rawName);
  await clash(db, name, id);
  const res = await db
    .prepare("UPDATE poll_options SET name = ?, emoji = ? WHERE id = ?")
    .bind(name, emoji, id)
    .run()
    .catch((e) => uniqueViolation(e, name));
  if (res.meta.changes === 0) throw new EditError("that game no longer exists", 404);
}

export async function remove(db: D1Database, id: number): Promise<void> {
  const res = await db.prepare("DELETE FROM poll_options WHERE id = ?").bind(id).run();
  if (res.meta.changes === 0) throw new EditError("that game no longer exists", 404);
  await renumber(db);
}

async function renumber(db: D1Database): Promise<void> {
  const { results } = await db
    .prepare("SELECT id FROM poll_options WHERE active = 1 ORDER BY position, id")
    .all<{ id: number }>();
  await setPoll(db, results.map((r) => r.id));
}

/**
 * Make `ids` the poll, in that order; every other game goes to the backlog.
 * This is what a drag-and-drop produces. Atomic: D1 runs a batch as one
 * transaction.
 */
export async function setPoll(db: D1Database, ids: unknown): Promise<void> {
  if (!Array.isArray(ids) || !ids.every((x) => Number.isInteger(x))) {
    throw new EditError("expected a list of game ids");
  }
  if (new Set(ids).size !== ids.length) throw new EditError("a game can only be in the poll once");
  if (ids.length > MAX_ACTIVE) {
    throw new EditError(`the poll holds at most ${MAX_ACTIVE} games; move one to the backlog first`);
  }
  if (ids.length) {
    const { results } = await db
      .prepare(`SELECT COUNT(*) AS n FROM poll_options WHERE id IN (${ids.map(() => "?").join(",")})`)
      .bind(...ids)
      .all<{ n: number }>();
    if (results[0].n !== ids.length) {
      throw new EditError("some of those games no longer exist; reload and try again", 409);
    }
  }
  await db.batch([
    db.prepare("UPDATE poll_options SET active = 0, position = 0 WHERE active = 1"),
    ...ids.map((id, i) =>
      db.prepare("UPDATE poll_options SET active = 1, position = ? WHERE id = ?").bind(i, id),
    ),
  ]);
}
