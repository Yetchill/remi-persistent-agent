//! Pure rules for classifying, comparing and dating candidate facts.

use super::{DAY_MS, MemoryCandidate};

pub(super) fn normalize(content: &str) -> String {
    content
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn contains_any(text: &str, markers: &[&str]) -> bool {
    markers.iter().any(|marker| text.contains(marker))
}

pub(super) fn worth_remembering(content: &str) -> bool {
    let normalized = normalize(content);
    let meaningful_chars = normalized
        .chars()
        .filter(|character| character.is_alphanumeric())
        .count();
    if asks_for_user_name(&normalized) && !states_user_name(&normalized) {
        return false;
    }
    let minimum = if states_user_name(&normalized) { 3 } else { 4 };
    if !(minimum..=2_000).contains(&meaningful_chars)
        || normalized.ends_with('?')
        || normalized.ends_with('？')
    {
        return false;
    }
    let trivial = [
        "hello",
        "hi",
        "hey",
        "thanks",
        "thank you",
        "good morning",
        "good night",
        "你好",
        "谢谢",
        "早上好",
        "晚安",
        "哈哈哈",
    ];
    !trivial.contains(&normalized.as_str())
        && !normalized.contains("user greeted")
        && !normalized.contains("用户打了招呼")
}

pub(super) fn classify(content: &str) -> &'static str {
    let lower = content.to_lowercase();
    if states_user_name(&lower) {
        return "semantic";
    }
    if contains_any(
        &lower,
        &[
            "remi",
            "desktop pet",
            "our relationship",
            "shared",
            "桌宠",
            "我们之间",
            "给你取名",
        ],
    ) {
        return "relationship";
    }
    if contains_any(
        &lower,
        &[
            "today",
            "yesterday",
            "tomorrow",
            "last week",
            "recently",
            "今天",
            "昨天",
            "明天",
            "上周",
            "最近",
            "正在",
            "准备",
        ],
    ) {
        "episodic"
    } else {
        "semantic"
    }
}

pub(super) fn source_type(candidate: &MemoryCandidate) -> String {
    let candidate = candidate.source_type.as_deref().unwrap_or("agent_inferred");
    match candidate {
        "user_explicit" | "agent_inferred" | "conversation" | "heartbeat" | "reflection"
        | "system" => candidate.to_string(),
        _ => "agent_inferred".to_string(),
    }
}

pub(super) fn temporal_validity(content: &str, occurred_at: i64) -> (Option<i64>, Option<i64>) {
    let lower = content.to_lowercase();
    if states_user_name(&lower) {
        return (None, None);
    }
    if contains_any(&lower, &["tomorrow", "明天"]) {
        return (Some(occurred_at), Some(occurred_at + 2 * DAY_MS));
    }
    if contains_any(&lower, &["today", "今天", "tonight", "今晚"]) {
        return (Some(occurred_at), Some(occurred_at + DAY_MS));
    }
    if contains_any(&lower, &["this week", "本周", "这周", "next week", "下周"]) {
        return (Some(occurred_at), Some(occurred_at + 14 * DAY_MS));
    }
    (None, None)
}

// Identity questions and self-introductions often have no overlapping terms.
// Keep the user's name separate from names assigned to the companion or a pet.
pub(super) fn asks_for_user_name(text: &str) -> bool {
    contains_any(
        text,
        &[
            "我是谁",
            "我叫什么",
            "我叫啥",
            "我叫谁",
            "我的姓名",
            "我的名字",
            "怎么称呼我",
            "我的称呼",
            "用户姓名",
            "用户名",
            "用户 名字",
            "用户 姓名",
            "用户身份",
            "who am i",
            "my name",
            "user name",
            "user's name",
        ],
    ) || matches!(text, "姓名" | "名字" | "用户 名称" | "name")
}

pub(super) fn states_user_name(text: &str) -> bool {
    if text.ends_with(['?', '？', '吗'])
        || contains_any(
            text,
            &[
                "我叫什么",
                "我叫啥",
                "我叫谁",
                "我叫你",
                "我叫他",
                "我叫她",
                "我叫它",
                "叫我起床",
                "不要叫我",
                "别叫我",
                "他叫我",
                "她叫我",
                "让我叫",
                "名字是什么",
                "名字叫什么",
                "名字是啥",
                "名字叫啥",
                "my name is not ",
            ],
        )
    {
        return false;
    }
    let prefixes = [
        "我的名字是",
        "我的名字叫",
        "我的名字为",
        "我名字是",
        "我名字叫",
        "我的姓名是",
        "我叫",
        "请叫我",
        "可以叫我",
        "以后叫我",
        "用户叫",
        "用户的名字是",
        "my name is ",
        "call me ",
        "user's name is ",
    ];
    text.strip_prefix("叫我")
        .is_some_and(|tail| tail.trim_start().starts_with(char::is_alphanumeric))
        || prefixes.iter().any(|prefix| {
            text.split_once(prefix)
                .is_some_and(|(_, value)| value.trim_start().starts_with(char::is_alphanumeric))
        })
}

/// Values may supersede one another only within the same revision key. The
/// owner borrows the normalized statement, so existing rows need no migration.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum RevisionKey<'a> {
    Fact(&'static str),
    Preference {
        attribute: &'static str,
        owner: &'a str,
    },
}

pub(super) fn revision_key(text: &str) -> Option<RevisionKey<'_>> {
    let attribute = memory_slot(text)?;
    if attribute.starts_with("preference:") {
        Some(RevisionKey::Preference {
            attribute,
            owner: preference_owner(text)?,
        })
    } else {
        Some(RevisionKey::Fact(attribute))
    }
}

// A preference can be revised only when its subject is unambiguous. In a
// compound sentence a change phrase can refer back to the previous clause.
// Never carry that subject into a separate sentence or across a new speaker.
fn preference_owner(text: &str) -> Option<&str> {
    let mut owner = None;
    let mut previous_clause = None;
    for clause in text.split_inclusive(['，', ',', '。', '.', '!', '！', '；', ';']) {
        let prior = previous_clause.take();
        let Some(prefix) = preference_prefix(clause.trim()) else {
            continue;
        };
        let subject = match owner_stem(prefix) {
            "" if !prefix.is_empty() => prior?,
            name => normalize_owner(name)?,
        };
        if owner.is_some_and(|known| known != subject) {
            return None;
        }
        owner = Some(subject);
        if clause.ends_with(['，', ',']) {
            previous_clause = owner;
        }
    }
    owner
}

fn preference_prefix(clause: &str) -> Option<&str> {
    let verbs = [
        "喜欢",
        "偏好",
        "偏爱",
        "最爱",
        "爱喝",
        "爱吃",
        "爱听",
        "喝",
        "吃",
        " prefer",
        " like",
        " drink",
        " eat",
        " love",
        " favorite",
        " favourite",
    ];
    let end = verbs.iter().filter_map(|verb| clause.find(verb)).min()?;
    Some(clause[..end].trim())
}

// Repeated modifiers such as "现在不" belong to the predicate, not the name.
fn owner_stem(mut prefix: &str) -> &str {
    const MODIFIERS: &[&str] = &[
        "不再",
        "现在",
        "一直",
        "已经",
        "如今",
        "后来",
        "改成",
        "改为",
        "改",
        "最",
        "更",
        "很",
        "不",
        " now",
        " really",
        " doesn't",
        " don't",
        " no longer",
        "'s",
        "的",
    ];
    while let Some(rest) = MODIFIERS.iter().find_map(|word| prefix.strip_suffix(word)) {
        prefix = rest.trim_end();
    }
    prefix
}

fn normalize_owner(name: &str) -> Option<&str> {
    match name {
        "我" | "本人" | "用户" | "i" | "my" | "user" | "the user" => Some("我"),
        "" | "他" | "她" | "它" | "他们" | "她们" | "he" | "she" | "they" => None,
        _ => {
            let named = ["我的", "我", "用户的", "my ", "the user's "]
                .iter()
                .find_map(|prefix| name.strip_prefix(prefix))
                .unwrap_or(name)
                .trim();
            (!named.is_empty()).then_some(named)
        }
    }
}

fn memory_slot(lower: &str) -> Option<&'static str> {
    if states_user_name(lower) {
        return Some("fact:user_name");
    }
    if contains_any(lower, &["coffee", "tea", "咖啡", "茶", "espresso", "latte"])
        && contains_any(
            lower,
            &[
                "drink", "prefer", "like", "favorite", "喝", "喜欢", "偏好", "最爱",
            ],
        )
    {
        return Some("preference:beverage");
    }
    if contains_any(lower, &["cat", "猫"]) && contains_any(lower, &["name", "叫", "名字"]) {
        return Some("fact:cat_name");
    }
    if contains_any(lower, &["dog", "狗"]) && contains_any(lower, &["name", "叫", "名字"]) {
        return Some("fact:dog_name");
    }
    if contains_any(lower, &["live in", "lives in", "住在", "居住"]) {
        return Some("fact:residence");
    }
    if contains_any(lower, &["work as", "works as", "职业", "工作是"]) {
        return Some("fact:occupation");
    }
    if contains_any(lower, &["color", "colour", "颜色"]) {
        return Some("preference:color");
    }
    if contains_any(lower, &["music", "song", "音乐", "歌"]) {
        return Some("preference:music");
    }
    if contains_any(lower, &["food", "dish", "吃", "食物", "菜"]) {
        return Some("preference:food");
    }
    if contains_any(lower, &["fruit", "mango", "peach", "水果", "芒果", "桃"])
        && contains_any(
            lower,
            &["prefer", "like", "favorite", "喜欢", "偏好", "最爱"],
        )
    {
        return Some("preference:fruit");
    }
    // Unknown preferences deliberately have no shared slot. Treating every
    // preference as one field would make unrelated facts supersede each other.
    None
}

pub(super) fn has_change_signal(content: &str) -> bool {
    contains_any(
        &content.to_lowercase(),
        &[
            "no longer",
            "don't",
            "doesn't",
            "not anymore",
            "now prefer",
            "changed",
            "不再",
            "不喜欢",
            "改成",
            "现在更",
            "不要",
        ],
    )
}

pub(super) fn source_reliability(source: Option<&str>) -> f64 {
    match source {
        Some("user_explicit" | "user_correction") => 1.0,
        Some("conversation") => 0.85,
        Some("system") => 0.8,
        Some("reflection") => 0.7,
        Some("agent_inferred") => 0.6,
        Some("heartbeat") => 0.45,
        _ => 0.5,
    }
}

pub(super) fn candidate_confidence(source: &str) -> f64 {
    match source {
        "user_explicit" | "user_correction" => 1.0,
        "conversation" | "system" => 0.85,
        "reflection" | "agent_inferred" => 0.7,
        "heartbeat" => 0.5,
        _ => 0.6,
    }
}
