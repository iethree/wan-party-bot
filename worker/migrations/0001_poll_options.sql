-- Same table the bot used to keep in wanparty.db, so existing rows import as is.
-- Each game is in the poll (active = 1, ordered by position) or in the backlog.
CREATE TABLE IF NOT EXISTS poll_options(
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    emoji TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL DEFAULT 0
);
