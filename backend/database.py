import sqlite3
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent.parent / "teacher.db"

SCHEMA = """
CREATE TABLE IF NOT EXISTS teachers(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, salt TEXT NOT NULL, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(
  token TEXT PRIMARY KEY, teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS students(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  name TEXT NOT NULL, age INTEGER, pay_type TEXT NOT NULL DEFAULT 'prepaid',
  fee REAL NOT NULL DEFAULT 0, parent_name TEXT DEFAULT '', parent_phone TEXT DEFAULT '',
  start_date TEXT DEFAULT '', notes TEXT DEFAULT '',
  created_at TEXT DEFAULT (date('now','localtime')));
CREATE TABLE IF NOT EXISTS payments(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  month TEXT NOT NULL, amount REAL NOT NULL, paid_date TEXT NOT NULL,
  UNIQUE(student_id, month));
CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'lecture', title TEXT DEFAULT '',
  start TEXT NOT NULL, duration INTEGER NOT NULL DEFAULT 60,
  link TEXT DEFAULT '', reminder INTEGER NOT NULL DEFAULT 15);
CREATE TABLE IF NOT EXISTS event_students(
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  PRIMARY KEY(event_id, student_id));
CREATE TABLE IF NOT EXISTS locations(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  name TEXT NOT NULL, UNIQUE(teacher_id, name));
CREATE TABLE IF NOT EXISTS event_exceptions(
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  day TEXT NOT NULL, PRIMARY KEY(event_id, day));
CREATE TABLE IF NOT EXISTS settings(
  teacher_id INTEGER PRIMARY KEY REFERENCES teachers(id) ON DELETE CASCADE,
  default_reminder INTEGER NOT NULL DEFAULT 15, permanent_link TEXT DEFAULT '');
"""


MIGRATIONS = [
    ("teachers", "subject", "TEXT DEFAULT ''"), ("teachers", "phone", "TEXT DEFAULT ''"),
    ("teachers", "email", "TEXT DEFAULT ''"), ("teachers", "google_sub", "TEXT DEFAULT ''"),
    ("teachers", "g_refresh", "TEXT DEFAULT ''"), ("teachers", "auto_backup", "INTEGER DEFAULT 0"),
    ("teachers", "last_backup", "TEXT DEFAULT ''"), ("teachers", "backup_error", "TEXT DEFAULT ''"),
    ("events", "repeat", "TEXT NOT NULL DEFAULT 'none'"), ("events", "repeat_until", "TEXT DEFAULT ''"),
]


def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def init_db():
    with get_db() as c:
        c.executescript(SCHEMA)
        for table, col, decl in MIGRATIONS:  # adds new columns to older databases
            try:
                c.execute(f"ALTER TABLE {table} ADD COLUMN {col} {decl}")
            except sqlite3.OperationalError:
                pass


def query(sql, args=(), one=False):
    conn = get_db()
    try:
        rows = conn.execute(sql, args).fetchall()
    finally:
        conn.close()
    return (rows[0] if rows else None) if one else rows


def execute(sql, args=()):
    conn = get_db()
    try:
        with conn:
            return conn.execute(sql, args).lastrowid
    finally:
        conn.close()


DEFAULT_LOCATIONS = ["اونلاين", "بركة السبع", "طنبشا"]


def seed_locations(tid):
    for n in DEFAULT_LOCATIONS:
        execute("INSERT OR IGNORE INTO locations(teacher_id,name) VALUES(?,?)", (tid, n))
