"""SQLite is owned by the service event loop. Never await inside a transaction."""

from uuid import uuid4

from .clock import now_ms
from .config import DEFAULTS, PET, SOUL
from .storage import connect, dump, initialize


def uid():
    return str(uuid4())


class Database:
    def __init__(self, path=":memory:", clock=now_ms):
        self.now = clock
        self.sql = connect(path)
        try:
            self.tables = initialize(self.sql)
        except BaseException:
            self.sql.close()
            raise
        self.log_bodies = False

    def get(self, kind, key, default=None):
        if kind == "credential":
            row = self.sql.execute(
                "SELECT secret FROM vault.credentials WHERE provider_id=?", (key,)
            ).fetchone()
            return row[0] if row else default
        return next(self.select(kind, "id=?", (key,), limit=1), default)

    def put(self, kind, key, value):
        if kind == "credential":
            endpoint = next(
                (
                    p["baseUrl"]
                    for p in self.setting("catalog")["providers"]
                    if p["id"] == key
                ),
                None,
            )
            self.sql.execute(
                """INSERT INTO vault.credentials(provider_id,endpoint,secret) VALUES(?,?,?)
                ON CONFLICT(provider_id) DO UPDATE SET endpoint=excluded.endpoint,secret=excluded.secret""",
                (key, endpoint, value),
            )
        else:
            table = self.tables[kind]
            self.sql.execute(table.upsert, table.encode(key, value))
        return value

    def add(self, collection, **fields):
        row = {"id": uid(), **fields}
        return self.put(collection, row["id"], row)

    def select(self, kind, where="1", params=(), *, order="seq DESC", limit=-1):
        """Internal SQL predicates only. Bind all external values through params."""
        table = self.tables[kind]
        cursor = self.sql.execute(
            f"""SELECT {table.columns} FROM {table.name}
            WHERE {where} ORDER BY {order} LIMIT ?""",
            (*params, limit),
        )
        return map(table.decode, cursor)

    def rows(self, kind, limit=-1):
        return list(self.select(kind, limit=limit))

    def remove(self, kind, key=None):
        if kind == "credential":
            if not key:
                raise ValueError("Provider ID required")
            return self.sql.execute(
                "DELETE FROM vault.credentials WHERE provider_id=?", (key,)
            ).rowcount
        table = self.tables[kind].name
        if key is None:
            return self.sql.execute(f"DELETE FROM {table}").rowcount
        return self.sql.execute(f"DELETE FROM {table} WHERE id=?", (key,)).rowcount

    def trim(self, kind, limit):
        if limit < 1:
            raise ValueError("Positive retention limit required")
        name = self.tables[kind].name
        # The primary key supplies the cutoff. Body rows cascade from requests.
        self.sql.execute(
            f"""DELETE FROM {name} WHERE seq <= (
            SELECT seq FROM {name} ORDER BY seq DESC LIMIT 1 OFFSET ?)""",
            (limit,),
        )

    def claim_due(self, now, lease_ms):
        table = self.tables["task"]
        row = self.sql.execute(
            f"""
            UPDATE tasks SET delivery_claimed_at=?1,updated_at=?1
            WHERE seq=(SELECT seq FROM tasks INDEXED BY reminders_due WHERE kind='reminder' AND status='pending'
                AND due_at<=?1 AND (delivery_claimed_at IS NULL OR delivery_claimed_at<=?2)
                ORDER BY due_at,seq LIMIT 1)
            RETURNING {table.columns}
        """,
            (now, now - lease_ms),
        ).fetchone()
        return table.decode(row) if row else None

    def acknowledge(self, key, token, shown):
        now = self.now()
        return (
            self.sql.execute(
                """
            UPDATE tasks SET delivery_claimed_at=NULL,updated_at=?,
              status=CASE WHEN ? THEN 'done' ELSE 'pending' END,
              delivered_at=CASE WHEN ? THEN ? ELSE NULL END
            WHERE id=? AND kind='reminder' AND status='pending' AND delivery_claimed_at=?
        """,
                (now, shown, shown, now, key, token),
            ).rowcount
            == 1
        )

    def setting(self, key):
        return self.get(
            "config",
            key,
            {
                "settings": DEFAULTS,
                "state": PET,
                "soul": SOUL,
                "catalog": {"providers": []},
            }[key],
        )

    def patch(self, key, **fields):
        return self.put("config", key, {**self.setting(key), **fields})

    def history(self, limit=12):
        return self.rows("message", limit)[::-1]

    def trace(self, event, action, reason=None, **data):
        self.add(
            "trace",
            eventId=event,
            actionType=action,
            timestamp=self.now(),
            success=not reason,
            reason=reason,
            payloadJson=dump(data),
        )
        self.trim("trace", 2000)

    def recent_receipts(self, events):
        """Keep the existing 128-trace window, decoding at most eight payloads."""
        if not events:
            return []
        marks = ",".join("?" for _ in events)
        return list(
            self.select(
                "trace",
                f"""event_id IN ({marks}) AND success=1
            AND action_type GLOB 'skill:*'
            AND seq >= COALESCE((SELECT seq FROM traces ORDER BY seq DESC LIMIT 1 OFFSET 127),0)
            AND json_type(payload_json,'$.receipt')='object'""",
                tuple(events),
                limit=8,
            )
        )
