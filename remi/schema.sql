-- Version 1. seq preserves insertion order even for equal timestamps and edits.
CREATE TABLE settings (
    seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
    value_json TEXT NOT NULL CHECK(json_valid(value_json))
) STRICT;

CREATE TABLE messages (
    seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL CHECK(role IN ('user','assistant')),
    content TEXT NOT NULL, timestamp INTEGER NOT NULL, event_id TEXT
) STRICT;
CREATE INDEX messages_event ON messages(event_id);

CREATE TABLE memories (
    seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL, status TEXT NOT NULL, content TEXT NOT NULL,
    importance REAL NOT NULL, confidence REAL NOT NULL,
    pinned INTEGER NOT NULL CHECK(pinned IN (0,1)),
    source_type TEXT NOT NULL, source_ref TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    last_accessed_at INTEGER, access_count INTEGER NOT NULL,
    valid_from INTEGER, valid_to INTEGER,
    extra_json TEXT CHECK(json_valid(extra_json))
) STRICT;
CREATE INDEX memories_status ON memories(status,seq);
CREATE INDEX memories_kind ON memories(status,kind,seq);
CREATE INDEX memories_expiry ON memories(valid_to)
    WHERE status='active' AND valid_to IS NOT NULL;

CREATE TABLE memory_relations (
    seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
    source_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    target_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    relation TEXT NOT NULL, created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX relations_source ON memory_relations(source_id);
CREATE INDEX relations_target ON memory_relations(target_id);

CREATE TABLE memory_operations (
    seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
    memory_id TEXT REFERENCES memories(id) ON DELETE CASCADE,
    operation TEXT NOT NULL, timestamp INTEGER NOT NULL, source_event_id TEXT,
    reason_label TEXT, related_memory_ids_json TEXT NOT NULL CHECK(json_valid(related_memory_ids_json)),
    detail_json TEXT NOT NULL CHECK(json_valid(detail_json))
) STRICT;
CREATE INDEX operations_memory ON memory_operations(memory_id,seq);
CREATE INDEX operations_event ON memory_operations(source_event_id);

CREATE TABLE notes (
    seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
    content TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE tasks (
    seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK(kind IN ('reminder','todo')),
    title TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','done','cancelled')),
    due_at INTEGER, delivery_claimed_at INTEGER, delivered_at INTEGER,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    CHECK(kind != 'reminder' OR due_at IS NOT NULL)
) STRICT;
CREATE INDEX tasks_status ON tasks(status,kind,due_at,created_at);
CREATE INDEX reminders_due ON tasks(due_at,seq)
    WHERE kind='reminder' AND status='pending';

CREATE TABLE proactive_messages (
    seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
    timestamp INTEGER NOT NULL, text TEXT NOT NULL
) STRICT;

CREATE TABLE traces (
    seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
    event_id TEXT NOT NULL, action_type TEXT NOT NULL, timestamp INTEGER NOT NULL,
    success INTEGER NOT NULL CHECK(success IN (0,1)), reason TEXT,
    payload_json TEXT NOT NULL CHECK(json_valid(payload_json))
) STRICT;
CREATE INDEX traces_event ON traces(event_id,seq);
CREATE INDEX traces_failure ON traces(seq) WHERE success=0;

CREATE TABLE requests (
    seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
    event_id TEXT NOT NULL, event_type TEXT NOT NULL, timestamp INTEGER NOT NULL,
    agent_step INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
    latency_ms INTEGER NOT NULL, success INTEGER NOT NULL CHECK(success IN (0,1)),
    error TEXT, input_tokens INTEGER, output_tokens INTEGER,
    has_body INTEGER NOT NULL CHECK(has_body IN (0,1)),
    extra_json TEXT CHECK(json_valid(extra_json))
) STRICT;
CREATE INDEX requests_event ON requests(event_id,agent_step);
CREATE TABLE request_bodies (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE REFERENCES requests(id) ON DELETE CASCADE,
    value_json TEXT NOT NULL CHECK(json_valid(value_json))
) STRICT;
