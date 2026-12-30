"""Map SQLite columns to the existing camelCase desktop and Python records."""

import json
import os
import sqlite3
from pathlib import Path

TABLES = {
    "config": "settings",
    "message": "messages",
    "memory": "memories",
    "relation": "memory_relations",
    "operation": "memory_operations",
    "note": "notes",
    "task": "tasks",
    "proactive": "proactive_messages",
    "trace": "traces",
    "request": "requests",
    "body": "request_bodies",
}
VERSION = 1
VAULT_SCHEMA = """CREATE TABLE IF NOT EXISTS vault.credentials(
    provider_id TEXT PRIMARY KEY, endpoint TEXT, secret TEXT NOT NULL
) STRICT"""


def dump(obj):
    return json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def public_name(column):
    first, *rest = column.split("_")
    return first + "".join(x.title() for x in rest)


class Table:
    """Build parameterized upserts once per connection, from the fixed schema."""

    def __init__(self, sql, name):
        self.name = name
        columns = [
            r[1]
            for r in sql.execute(f"PRAGMA main.table_info({name})")
            if r[1] != "seq"
        ]
        if not columns or columns[0] != "id":
            raise RuntimeError(f"Missing or invalid table: {name}")
        self.columns = ",".join(columns)
        self.keys = tuple(public_name(c) for c in columns)
        self.has_extra = "extra_json" in columns
        self.document = "value_json" in columns
        self.booleans = {"pinned", "success", "hasBody"}.intersection(self.keys)
        updates = ",".join(f"{c}=excluded.{c}" for c in columns[1:])
        placeholders = ",".join("?" for _ in columns)
        self.upsert = f"""INSERT INTO {name} ({self.columns}) VALUES ({placeholders})
            ON CONFLICT(id) DO UPDATE SET {updates}"""

    def encode(self, key, value):
        if self.document:
            return key, dump(value)
        if value.get("id") != key:
            raise ValueError(f"Invalid id in {self.name}")
        data = value.copy()
        fields = [data.pop(k, None) for k in self.keys if k != "extraJson"]
        if self.has_extra:
            fields.append(dump(data) if data else None)
        elif data:
            raise ValueError(f"Unknown fields in {self.name}")
        return fields

    def decode(self, row):
        if self.document:
            return json.loads(row[1])
        data = dict(zip(self.keys, row, strict=True))
        if self.has_extra:
            extra = data.pop("extraJson")
            if extra:
                data.update(json.loads(extra))
        for key in self.booleans:
            data[key] = bool(data[key])
        # The task and history APIs distinguish absent fields from null.
        for key in (
            "eventId",
            "lastAccessedAt",
            "deliveryClaimedAt",
            "deliveredAt",
            "dueAt",
        ):
            if data.get(key) is None:
                data.pop(key, None)
        return data


def private_file(path):
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        if os.fstat(fd).st_uid != os.getuid():
            raise PermissionError("Invalid database owner")
        os.fchmod(fd, 0o600)
    finally:
        os.close(fd)


def connect(path):
    private = ":memory:"
    if str(path) != ":memory:":
        path = Path(path).absolute()
        private = path.parent / "credentials" / path.name
        private.parent.mkdir(mode=0o700, exist_ok=True)
        info = private.parent.lstat()
        if (
            private.parent.is_symlink()
            or info.st_uid != os.getuid()
            or info.st_mode & 0o077
        ):
            raise PermissionError("Credential directory must be private (0700)")
        private_file(path)
        private_file(private)
    sql = sqlite3.connect(path)
    try:
        sql.execute("PRAGMA foreign_keys=ON")
        sql.execute("PRAGMA secure_delete=ON")
        sql.execute("ATTACH DATABASE ? AS vault", (str(private),))
        sql.execute("PRAGMA vault.secure_delete=ON")
        sql.create_function("unicode_lower", 1, str.lower, deterministic=True)
        return sql
    except BaseException:
        sql.close()
        raise


def initialize(sql):
    version = sql.execute("PRAGMA main.user_version").fetchone()[0]
    names = {
        r[0]
        for r in sql.execute("SELECT name FROM main.sqlite_master WHERE type='table'")
    }
    if version == VERSION:
        if "records" in names:
            raise RuntimeError(
                "Legacy and current Remi data coexist. Refusing to overwrite either."
            )
        sql.execute(VAULT_SCHEMA)
        tables = {k: Table(sql, t) for k, t in TABLES.items()}
    elif version == 0 and names in (set(), {"records"}):
        # During migration SQLite's rollback journal can commit changes to
        # both files atomically. Switching out of WAL also checkpoints old pages.
        if sql.execute("PRAGMA main.journal_mode=DELETE").fetchone()[0] not in (
            "delete",
            "memory",
        ):
            raise RuntimeError("Cannot obtain a rollback journal for upgrade")
        schema = Path(__file__).with_name("schema.sql").read_text()
        with sql:
            sql.executescript("BEGIN IMMEDIATE;\n" + schema)
            sql.execute(VAULT_SCHEMA)
            tables = {k: Table(sql, t) for k, t in TABLES.items()}
            if "records" in names:
                migrate(sql, tables)
            sql.execute(f"PRAGMA main.user_version={VERSION}")
    else:
        raise RuntimeError(
            "Unrecognized Remi database version. No migration performed."
        )
    sql.execute("PRAGMA main.journal_mode=WAL")
    return tables


def migrate(sql, tables):
    """Stream 0f5804d records in insertion order. Abort on unknown or invalid data."""
    sql.execute("PRAGMA defer_foreign_keys=ON")
    catalog = sql.execute(
        "SELECT data FROM records WHERE kind='config' AND id='catalog'"
    ).fetchone()
    providers = json.loads(catalog[0])["providers"] if catalog else []
    endpoints = {p["id"]: p.get("baseUrl") for p in providers}
    counts = {kind: 0 for kind in tables}
    for kind, key, raw in sql.execute("SELECT kind,id,data FROM records ORDER BY seq"):
        if kind == "credential":
            secret = json.loads(raw)
            if not isinstance(secret, str) or not secret:
                raise ValueError("Invalid legacy credential")
            sql.execute(
                "INSERT INTO vault.credentials(provider_id,endpoint,secret) VALUES (?,?,?)",
                (key, endpoints.get(key), secret),
            )
            continue
        if kind not in tables:
            raise ValueError("Unsupported legacy collection")
        table = tables[kind]
        sql.execute(table.upsert, table.encode(key, json.loads(raw)))
        counts[kind] += 1
    for kind, count in counts.items():
        if (
            sql.execute(f"SELECT count(*) FROM {tables[kind].name}").fetchone()[0]
            != count
        ):
            raise ValueError("Legacy migration count mismatch")
    if sql.execute("PRAGMA main.foreign_key_check").fetchone():
        raise ValueError("Invalid legacy references")
    sql.execute("DROP TABLE records")
