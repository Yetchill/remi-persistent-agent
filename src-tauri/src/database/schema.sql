-- New installations use this schema. Add upgrades for existing columns in schema.rs.
CREATE TABLE IF NOT EXISTS agent_events (
    id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    source TEXT NOT NULL,
    timestamp INTEGER NOT NULL,
    payload_json TEXT
);

CREATE TABLE IF NOT EXISTS agent_actions (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL,
    action_type TEXT NOT NULL,
    timestamp INTEGER NOT NULL,
    payload_json TEXT,
    success INTEGER NOT NULL,
    error TEXT
);

CREATE TABLE IF NOT EXISTS llm_calls (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    event_type TEXT NOT NULL,
    timestamp INTEGER NOT NULL,
    request_json TEXT NOT NULL,
    response_json TEXT,
    input_tokens INTEGER,
    output_tokens INTEGER,
    latency_ms INTEGER NOT NULL,
    success INTEGER NOT NULL,
    error TEXT
);
CREATE INDEX IF NOT EXISTS idx_llm_calls_timestamp ON llm_calls(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_actions_by_time ON agent_actions(timestamp DESC);

CREATE TABLE IF NOT EXISTS pet_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    -- Reserved for v0.2 database compatibility. No longer read by the app.
    energy REAL NOT NULL,
    boredom REAL NOT NULL,
    mood TEXT NOT NULL,
    activity TEXT NOT NULL,
    current_goal TEXT,
    x INTEGER NOT NULL,
    y INTEGER NOT NULL,
    opacity REAL NOT NULL,
    last_user_interaction_at INTEGER,
    last_agent_interaction_at INTEGER,
    last_heartbeat_at INTEGER
);

CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    timestamp INTEGER NOT NULL,
    FOREIGN KEY (conversation_id) REFERENCES conversations(id)
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation_time
    ON messages(conversation_id, timestamp DESC);

CREATE TABLE IF NOT EXISTS memories (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    content TEXT NOT NULL,
    importance REAL NOT NULL DEFAULT 0.5,
    pinned INTEGER NOT NULL DEFAULT 0,
    confidence REAL NOT NULL DEFAULT 1.0,
    status TEXT NOT NULL DEFAULT 'active',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_accessed_at INTEGER,
    access_count INTEGER NOT NULL DEFAULT 0,
    valid_from INTEGER,
    valid_to INTEGER,
    source_type TEXT,
    source_ref TEXT,
    embedding_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_memories_active_kind
    ON memories(status, kind, updated_at DESC);

CREATE TABLE IF NOT EXISTS memory_relations (
    source_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    relation TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (source_id, target_id, relation),
    FOREIGN KEY (source_id) REFERENCES memories(id),
    FOREIGN KEY (target_id) REFERENCES memories(id)
);

CREATE TABLE IF NOT EXISTS memory_operations (
    id TEXT PRIMARY KEY,
    memory_id TEXT,
    operation TEXT NOT NULL,
    timestamp INTEGER NOT NULL,
    source_event_id TEXT,
    reason_label TEXT,
    related_memory_ids_json TEXT,
    detail_json TEXT,
    FOREIGN KEY (memory_id) REFERENCES memories(id)
);
CREATE INDEX IF NOT EXISTS idx_memory_operations_time
    ON memory_operations(timestamp DESC);

CREATE TABLE IF NOT EXISTS agent_metadata (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    pet_name TEXT NOT NULL,
    pet_size TEXT NOT NULL,
    auto_wander INTEGER NOT NULL,
    wander_interval_seconds INTEGER NOT NULL,
    movement_speed TEXT NOT NULL,
    proactive_interaction INTEGER NOT NULL,
    agent_heartbeat INTEGER NOT NULL,
    agent_heartbeat_interval_seconds INTEGER NOT NULL DEFAULT 600,
    heartbeat_dev_mode INTEGER NOT NULL DEFAULT 0,
    proactive_cooldown_minutes INTEGER NOT NULL DEFAULT 30,
    max_proactive_messages_per_hour INTEGER NOT NULL DEFAULT 2,
    do_not_disturb INTEGER NOT NULL DEFAULT 0,
    proactive_frequency TEXT NOT NULL DEFAULT 'normal',
    quiet_hours_enabled INTEGER NOT NULL DEFAULT 0,
    quiet_hours_start TEXT NOT NULL DEFAULT '23:00',
    quiet_hours_end TEXT NOT NULL DEFAULT '08:00'
);

CREATE TABLE IF NOT EXISTS providers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    provider_type TEXT NOT NULL,
    base_url TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    has_api_key INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS provider_models (
    id TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL,
    name TEXT NOT NULL,
    model_id TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    FOREIGN KEY (provider_id) REFERENCES providers(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS provider_selection (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    active_provider_id TEXT,
    active_model_id TEXT
);

CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notes_updated_at ON notes(updated_at DESC);

CREATE TABLE IF NOT EXISTS task_items (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    due_at INTEGER,
    status TEXT NOT NULL,
    delivered_at INTEGER,
    delivery_claimed_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_items_kind_status_due
    ON task_items(kind, status, due_at);
