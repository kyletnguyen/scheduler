-- Posting a month's schedule (frozen, versioned snapshots), the log of what was
-- sent to whom, and the markers shown above dates on the printed sheet.

CREATE TABLE IF NOT EXISTS schedule_posts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    month      TEXT    NOT NULL,              -- YYYY-MM
    version    INTEGER NOT NULL,              -- 1, 2, 3 ... per month
    posted_at  TEXT    NOT NULL,              -- ISO-8601 UTC
    initials   TEXT    NOT NULL,
    notes      TEXT,
    snapshot   TEXT    NOT NULL,              -- JSON: assignments + time off at posting time
    UNIQUE(month, version)
);

CREATE INDEX IF NOT EXISTS idx_posts_month ON schedule_posts(month);

CREATE TABLE IF NOT EXISTS send_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id     INTEGER NOT NULL REFERENCES schedule_posts(id) ON DELETE CASCADE,
    employee_id INTEGER NOT NULL,
    channel     TEXT    NOT NULL CHECK (channel IN ('eml', 'print')),
    kind        TEXT    NOT NULL CHECK (kind IN ('full', 'changes')),
    status      TEXT    NOT NULL,             -- 'written' | 'printed' | 'error'
    path        TEXT,
    detail      TEXT,
    created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_send_log_post ON send_log(post_id);
CREATE INDEX IF NOT EXISTS idx_send_log_employee ON send_log(employee_id);

CREATE TABLE IF NOT EXISTS day_markers (
    id    INTEGER PRIMARY KEY AUTOINCREMENT,
    date  TEXT NOT NULL,                      -- YYYY-MM-DD
    kind  TEXT NOT NULL CHECK (kind IN ('attest', 'flag', 'holiday')),
    label TEXT,
    UNIQUE(date, kind)
);

CREATE INDEX IF NOT EXISTS idx_day_markers_date ON day_markers(date);
