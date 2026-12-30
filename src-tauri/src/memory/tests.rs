//! Lifecycle, retrieval, provenance and inspector regression tests.

use super::policy::{classify, worth_remembering};
use super::*;
use crate::database::Database;
use std::collections::HashSet;

fn candidate(content: &str, source_ref: &str) -> MemoryCandidate {
    MemoryCandidate {
        content: content.to_string(),
        source_ref: Some(source_ref.to_string()),
        source_type: Some("user_explicit".to_string()),
        occurred_at: Some(1_000_000),
    }
}

#[test]
fn selectively_filters_and_classifies_candidates() {
    assert!(!worth_remembering("hello"));
    assert!(worth_remembering("User's cat is named Cream"));
    assert_eq!(classify("User prefers tea"), "semantic");
    assert_eq!(classify("Today the user started a new job"), "episodic");
    assert_eq!(
        classify("The user named the desktop pet Remi"),
        "relationship"
    );
}

#[test]
fn preference_update_supersedes_stale_memory() {
    let database = Database::in_memory().unwrap();
    let coffee = write_candidate(&database, candidate("User drinks coffee", "message-1"))
        .unwrap()
        .memory
        .unwrap();
    let result = write_candidate(
        &database,
        candidate(
            "User doesn't drink coffee anymore and now prefers tea",
            "message-2",
        ),
    )
    .unwrap();
    assert_eq!(result.decision, "SUPERSEDE");
    assert_eq!(database.get_memory(&coffee.id).unwrap().status, "outdated");
    let active = retrieve(
        &database,
        "What does the user prefer to drink?",
        3,
        1_000_001,
    )
    .unwrap();
    assert!(active[0].content.contains("tea"));
    assert!(
        database
            .list_memory_relations()
            .unwrap()
            .iter()
            .any(|relation| {
                relation.relation == "supersedes" && relation.target_id == coffee.id
            })
    );
}

#[test]
fn explicit_residence_correction_replaces_the_previous_city() {
    let database = Database::in_memory().unwrap();
    let beijing = write_candidate(&database, candidate("我住在北京。", "city-1"))
        .unwrap()
        .memory
        .unwrap();
    let corrected = write_candidate(
        &database,
        candidate("刚才说错了，我现在住在上海。", "city-2"),
    )
    .unwrap();
    assert_eq!(corrected.decision, "SUPERSEDE");
    assert_eq!(database.get_memory(&beijing.id).unwrap().status, "outdated");
    let current = retrieve(&database, "我现在住在哪里？", 3, 1_000_001).unwrap();
    assert_eq!(current.len(), 1);
    assert!(current[0].content.contains("上海"));
}

#[test]
fn chinese_cjk_retrieval_finds_an_explicit_preference() {
    let database = Database::in_memory().unwrap();
    write_candidate(&database, candidate("我最喜欢喝茉莉花茶。", "cjk-1")).unwrap();
    let selected = retrieve(&database, "我喜欢什么饮料？", 3, 1_000_001).unwrap();
    assert_eq!(selected.len(), 1);
    assert!(selected[0].content.contains("茉莉花茶"));
}

#[test]
fn fruit_preference_update_supersedes_stale_memory() {
    let database = Database::in_memory().unwrap();
    let mango = write_candidate(
        &database,
        candidate("My favorite fruit is mango", "fruit-1"),
    )
    .unwrap()
    .memory
    .unwrap();
    let peach = write_candidate(
        &database,
        candidate(
            "I don't really like mango anymore. My favorite fruit is peach",
            "fruit-2",
        ),
    )
    .unwrap();
    assert_eq!(peach.decision, "SUPERSEDE");
    assert_eq!(database.get_memory(&mango.id).unwrap().status, "outdated");
    let current = retrieve(&database, "What is my favorite fruit?", 3, 1_000_001).unwrap();
    assert_eq!(current.len(), 1);
    assert!(current[0].content.contains("peach"));
}

#[test]
fn stable_fact_survives_long_range_retrieval() {
    let database = Database::in_memory().unwrap();
    write_candidate(
        &database,
        candidate("My favorite drink is iced latte", "stable-1"),
    )
    .unwrap();
    let much_later = 1_000_000 + 10 * 365 * DAY_MS;
    let selected = retrieve(&database, "What is my favorite drink?", 3, much_later).unwrap();
    assert_eq!(selected.len(), 1);
    assert!(selected[0].content.contains("iced latte"));
}

#[test]
fn unrelated_preferences_do_not_supersede_each_other() {
    let database = Database::in_memory().unwrap();
    write_candidate(
        &database,
        candidate("User likes hiking on weekends", "preference-1"),
    )
    .unwrap();
    let result = write_candidate(
        &database,
        candidate("User likes reading science fiction", "preference-2"),
    )
    .unwrap();
    assert_eq!(result.decision, "ADD");
    assert_eq!(database.list_active_memories().unwrap().len(), 2);
}

#[test]
fn inferred_memory_cannot_replace_an_explicit_user_fact() {
    let database = Database::in_memory().unwrap();
    let original = write_candidate(
        &database,
        candidate("User prefers coffee", "explicit-preference"),
    )
    .unwrap()
    .memory
    .unwrap();
    let mut inferred = candidate(
        "User no longer drinks coffee and now prefers tea",
        "heartbeat-inference",
    );
    inferred.source_type = Some("heartbeat".to_string());
    let result = write_candidate(&database, inferred).unwrap();
    assert_eq!(result.decision, "IGNORE");
    assert_eq!(result.lifecycle.reason_label, "lower_reliability_conflict");
    assert_eq!(database.get_memory(&original.id).unwrap().status, "active");
    assert_eq!(database.list_active_memories().unwrap().len(), 1);
}

#[test]
fn ambient_heartbeat_excludes_agent_generated_claims() {
    let database = Database::in_memory().unwrap();
    let mut fabricated = candidate("User attended an event yesterday", "fabricated-heartbeat");
    fabricated.source_type = Some("heartbeat".to_string());
    let stored = write_candidate(&database, fabricated)
        .unwrap()
        .memory
        .unwrap();
    assert_eq!(stored.source_type.as_deref(), Some("heartbeat"));
    assert!(
        retrieve(&database, "AGENT_HEARTBEAT", 6, 1_000_001)
            .unwrap()
            .is_empty()
    );
    assert!(
        retrieve(
            &database,
            "What happened at the event yesterday?",
            6,
            1_000_001,
        )
        .unwrap()
        .is_empty()
    );
}

#[test]
fn retrieval_avoids_irrelevant_context_but_supports_ambient_heartbeat() {
    let database = Database::in_memory().unwrap();
    write_candidate(
        &database,
        candidate("User's cat is named Nainiu", "retrieval-1"),
    )
    .unwrap();
    assert!(
        retrieve(&database, "Rust compiler optimization flags", 6, 1_000_001)
            .unwrap()
            .is_empty()
    );
    let ambient = retrieve(&database, "AGENT_HEARTBEAT", 6, 1_000_002).unwrap();
    assert_eq!(ambient.len(), 1);
    assert!(ambient[0].content.contains("Nainiu"));
}

#[test]
fn temporary_event_has_validity_and_expires() {
    let database = Database::in_memory().unwrap();
    let memory = write_candidate(
        &database,
        candidate("User has an interview tomorrow", "message-time"),
    )
    .unwrap()
    .memory
    .unwrap();
    assert_eq!(memory.kind, "episodic");
    assert!(memory.valid_to.is_some());
    let after = memory.valid_to.unwrap() + 1;
    assert!(
        retrieve(&database, "interview", 3, after)
            .unwrap()
            .is_empty()
    );
    assert_eq!(database.get_memory(&memory.id).unwrap().status, "outdated");
}

#[test]
fn provenance_distinguishes_explicit_and_inferred() {
    let database = Database::in_memory().unwrap();
    let explicit = write_candidate(&database, candidate("User lives in Shanghai", "m1"))
        .unwrap()
        .memory
        .unwrap();
    let mut inferred = candidate("User may enjoy quiet mornings", "reflection-1");
    inferred.source_type = Some("agent_inferred".to_string());
    let inferred = write_candidate(&database, inferred)
        .unwrap()
        .memory
        .unwrap();
    assert_eq!(explicit.source_type.as_deref(), Some("user_explicit"));
    assert_eq!(inferred.source_type.as_deref(), Some("agent_inferred"));
}

#[test]
fn archived_memory_is_forgotten_by_retrieval() {
    let database = Database::in_memory().unwrap();
    let memory = write_candidate(
        &database,
        candidate("User's cat is named Nainiu", "forget-1"),
    )
    .unwrap()
    .memory
    .unwrap();
    archive(&database, &memory.id, 1_000_001).unwrap();
    assert!(
        retrieve(&database, "What is the cat named?", 3, 1_000_002)
            .unwrap()
            .is_empty()
    );
    assert_eq!(database.get_memory(&memory.id).unwrap().status, "archived");
}

#[test]
fn inspector_searches_filters_and_returns_detail() {
    let database = Database::in_memory().unwrap();
    let shanghai = write_candidate(&database, candidate("User lives in Shanghai", "search-1"))
        .unwrap()
        .memory
        .unwrap();
    let cat = write_candidate(
        &database,
        candidate("User's cat is named Nainiu", "search-2"),
    )
    .unwrap()
    .memory
    .unwrap();
    archive(&database, &cat.id, 1_000_001).unwrap();

    let snapshot = viewer_snapshot(
        &database,
        MemoryFilter {
            kind: Some("semantic".to_string()),
            status: Some("active".to_string()),
            query: Some("SHANGHAI".to_string()),
        },
        20,
    )
    .unwrap();
    assert_eq!(snapshot.memories.len(), 1);
    assert_eq!(snapshot.memories[0].id, shanghai.id);
    assert_eq!(snapshot.counts.active, 1);
    assert_eq!(snapshot.counts.archived, 1);
    assert_eq!(snapshot.counts.total, 2);

    let detail = detail(&database, &shanghai.id).unwrap();
    assert_eq!(detail.memory.source_ref.as_deref(), Some("search-1"));
    assert!(detail.operations.iter().any(|item| item.operation == "ADD"));
}

#[test]
fn user_edit_records_correction_provenance() {
    let database = Database::in_memory().unwrap();
    let memory = write_candidate(&database, candidate("User lives in Beijing", "edit-source"))
        .unwrap()
        .memory
        .unwrap();
    let edited = user_edit(
        &database,
        &memory.id,
        UserMemoryEdit {
            content: "User lives in Shanghai".to_string(),
            kind: None,
            importance: Some(0.85),
            confidence: Some(1.0),
        },
        1_000_002,
    )
    .unwrap();
    assert_eq!(edited.source_type.as_deref(), Some("user_correction"));
    assert_eq!(edited.source_ref.as_deref(), Some("memory-inspector"));
    assert_eq!(edited.content, "User lives in Shanghai");
    let operations = database.list_memory_operations_for(&memory.id, 20).unwrap();
    assert_eq!(operations[0].operation, "USER_EDIT");
    assert!(
        operations[0]
            .detail_json
            .as_deref()
            .is_some_and(|detail| detail.contains("User lives in Beijing"))
    );
}

#[test]
fn archive_restore_and_pin_use_explicit_user_traces() {
    let database = Database::in_memory().unwrap();
    let pinned = write_candidate(
        &database,
        candidate("User's favorite color is blue", "pin-1"),
    )
    .unwrap()
    .memory
    .unwrap();
    let cat = write_candidate(&database, candidate("User's cat is named Nainiu", "pin-2"))
        .unwrap()
        .memory
        .unwrap();

    archive(&database, &cat.id, 1_000_001).unwrap();
    assert_eq!(database.get_memory(&cat.id).unwrap().status, "archived");
    restore(&database, &cat.id, 1_000_002).unwrap();
    assert_eq!(database.get_memory(&cat.id).unwrap().status, "active");

    let previous_importance = pinned.importance;
    let pinned = pin(&database, &pinned.id, 1_000_003).unwrap();
    assert!(pinned.pinned);
    assert!(pinned.importance > previous_importance);
    // Pinning raises only the normal importance factor. It does not force an
    // irrelevant memory into the result ahead of a relevant one.
    let selected = retrieve(&database, "What is the cat named?", 1, 1_000_004).unwrap();
    assert_eq!(selected[0].id, cat.id);

    let operation_names: HashSet<String> = database
        .list_memory_operations(20)
        .unwrap()
        .into_iter()
        .map(|item| item.operation)
        .collect();
    assert!(operation_names.contains("ARCHIVE"));
    assert!(operation_names.contains("RESTORE"));
    assert!(operation_names.contains("PIN"));
}

#[test]
fn user_delete_removes_memory_relations_and_old_operations() {
    let database = Database::in_memory().unwrap();
    let coffee = write_candidate(&database, candidate("User drinks coffee", "delete-1"))
        .unwrap()
        .memory
        .unwrap();
    write_candidate(
        &database,
        candidate(
            "User doesn't drink coffee anymore and now prefers tea",
            "delete-2",
        ),
    )
    .unwrap();
    let result = delete(&database, &coffee.id, 1_000_003).unwrap();
    assert_eq!(result.deleted_id, coffee.id);
    assert!(result.relations_deleted >= 1);
    assert!(result.operations_deleted >= 1);
    assert!(database.get_memory(&coffee.id).is_err());
    assert!(
        database
            .list_memory_relations_for(&coffee.id)
            .unwrap()
            .is_empty()
    );

    let operations = database.list_memory_operations(50).unwrap();
    assert!(operations.iter().any(|item| {
        item.operation == "USER_DELETE"
            && item.memory_id.is_none()
            && item
                .detail_json
                .as_deref()
                .is_some_and(|detail| detail.contains(&coffee.id))
    }));
    assert!(!operations.iter().any(|item| {
        item.memory_id.as_deref() == Some(&coffee.id)
            || item
                .related_memory_ids_json
                .as_deref()
                .is_some_and(|ids| ids.contains(&coffee.id))
    }));
}

#[test]
fn retrieves_persisted_memory_after_database_reopen() {
    let path = std::env::temp_dir().join(format!("remi-memory-{}.sqlite3", Uuid::new_v4()));
    {
        let database = Database::open(&path).unwrap();
        let result = write_candidate(
            &database,
            candidate("My favorite drink is iced latte", "message-1"),
        )
        .unwrap();
        assert_eq!(result.decision, "ADD");
    }
    {
        let database = Database::open(&path).unwrap();
        let memories = retrieve(&database, "What drink do I like?", 3, timestamp_ms()).unwrap();
        assert_eq!(memories[0].content, "My favorite drink is iced latte");
    }
    let _ = std::fs::remove_file(path);
}

#[test]
fn identity_questions_recall_a_confirmed_name_across_restart_and_correction() {
    let path = std::env::temp_dir().join(format!("remi-name-{}.sqlite3", Uuid::new_v4()));
    {
        let db = Database::open(&path).unwrap();
        let result = write_candidate(&db, candidate("请记住，我叫小林", "first")).unwrap();
        assert_eq!(result.decision, "ADD");
    }
    {
        let db = Database::open(&path).unwrap();
        for query in [
            "我是谁？",
            "还记得我叫什么吗",
            "用户 名字 身份",
            "Who am I?",
            "What's my name?",
        ] {
            let hits = retrieve(&db, query, 6, 1_100_000).unwrap();
            assert_eq!(hits.len(), 1, "{query}");
            assert_eq!(hits[0].content, "请记住，我叫小林");
        }
        let changed = write_candidate(&db, candidate("以后叫我阿青", "correction")).unwrap();
        assert_eq!(changed.decision, "SUPERSEDE");
        let hits = retrieve(&db, "我的名字是什么？", 6, 1_200_000).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].content, "以后叫我阿青");
        archive(&db, &hits[0].id, 1_210_000).unwrap();
        assert!(retrieve(&db, "我是谁", 6, 1_220_000).unwrap().is_empty());
    }
    let _ = std::fs::remove_file(path);
}

#[test]
fn a_pet_name_a_question_or_an_inference_cannot_identify_the_user() {
    let db = Database::in_memory().unwrap();
    for text in [
        "猫的名字是小白",
        "我的狗叫小花",
        "我给你取名叫 Remi",
        "明天叫我起床",
    ] {
        write_candidate(&db, candidate(text, "other")).unwrap();
    }
    for query in [
        "你知道我是谁吗",
        "你知道我叫什么吗",
        "我的名字是什么",
        "我叫啥",
    ] {
        assert!(!worth_remembering(query), "{query}");
    }
    let mut guess = candidate("用户叫小林", "guess");
    guess.source_type = Some("agent_inferred".to_owned());
    write_candidate(&db, guess).unwrap();
    assert!(retrieve(&db, "我是谁", 6, 1_100_000).unwrap().is_empty());

    let result = write_candidate(&db, candidate("My name is Lin", "direct")).unwrap();
    assert_eq!(result.decision, "SUPERSEDE");
    let hits = retrieve(&db, "我叫什么", 6, 1_200_000).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].content, "My name is Lin");
    assert_eq!(hits[0].source_type.as_deref(), Some("user_explicit"));
}

#[test]
fn family_preference_coexists_with_a_later_user_correction() {
    let db = Database::in_memory().unwrap();
    let original = write_candidate(&db, candidate("我最喜欢喝咖啡。", "self"))
        .unwrap()
        .memory
        .unwrap();
    let family = write_candidate(&db, candidate("妹妹最喜欢喝茶。", "family")).unwrap();
    assert_eq!(family.decision, "ADD");
    assert_eq!(db.get_memory(&original.id).unwrap().status, "active");
    assert!(db.list_memory_relations().unwrap().is_empty());

    let changed = write_candidate(&db, candidate("我现在最喜欢喝红茶。", "change")).unwrap();
    assert_eq!(changed.decision, "SUPERSEDE");
    assert_eq!(changed.lifecycle.related_memory_ids, [original.id]);
    assert_eq!(
        db.get_memory(&family.memory.unwrap().id).unwrap().status,
        "active"
    );
    assert_eq!(db.list_active_memories().unwrap().len(), 2);
}

#[test]
fn distinct_owners_can_each_revise_their_own_preference() {
    let db = Database::in_memory().unwrap();
    let write = |content: &str| write_candidate(&db, candidate(content, "dialogue")).unwrap();
    let a = write("姐姐最喜欢喝咖啡。").memory.unwrap();
    let b = write("弟弟最喜欢喝茶。").memory.unwrap();
    let change = write("我的姐姐现在更喜欢喝红茶。");
    assert_eq!(change.decision, "SUPERSEDE");
    assert_eq!(change.lifecycle.related_memory_ids, [a.id]);
    assert_eq!(db.get_memory(&b.id).unwrap().status, "active");
    assert_eq!(db.list_active_memories().unwrap().len(), 2);
}

#[test]
fn ambiguous_or_multiple_owners_do_not_retire_a_preference() {
    let db = Database::in_memory().unwrap();
    let original = write_candidate(&db, candidate("我最喜欢喝咖啡。", "one"))
        .unwrap()
        .memory
        .unwrap();
    for statement in ["她喜欢喝茶。", "喜欢喝茶。", "我喜欢喝茶，姐姐最爱咖啡。"]
    {
        let result = write_candidate(&db, candidate(statement, "other")).unwrap();
        assert_eq!(result.decision, "ADD", "{statement}");
    }
    assert_eq!(db.get_memory(&original.id).unwrap().status, "active");
    assert!(db.list_memory_relations().unwrap().is_empty());
}

#[test]
fn an_omitted_subject_can_follow_a_change_in_the_same_sentence() {
    let db = Database::in_memory().unwrap();
    let first = write_candidate(&db, candidate("我喜欢喝咖啡。", "one"))
        .unwrap()
        .memory
        .unwrap();
    let update =
        write_candidate(&db, candidate("我不喜欢喝咖啡了，现在喜欢喝茶。", "two")).unwrap();
    assert_eq!(update.decision, "SUPERSEDE");
    assert_eq!(update.lifecycle.related_memory_ids, [first.id]);
    let other = write_candidate(
        &db,
        candidate("朋友不喜欢喝咖啡了，现在喜欢喝茶。", "three"),
    )
    .unwrap();
    assert_eq!(other.decision, "ADD");
    assert_eq!(db.list_active_memories().unwrap().len(), 2);
}

#[test]
fn an_unresolved_subject_after_a_sentence_break_does_not_overwrite() {
    let db = Database::in_memory().unwrap();
    write_candidate(&db, candidate("我喜欢喝咖啡。", "one")).unwrap();
    for text in [
        "我不喜欢喝咖啡了。现在喜欢喝茶。",
        "她不喜欢喝咖啡了，现在喜欢喝茶。",
    ] {
        let outcome = write_candidate(&db, candidate(text, "other")).unwrap();
        assert_eq!(outcome.decision, "ADD", "{text}");
    }
    assert!(db.list_memory_relations().unwrap().is_empty());
}
