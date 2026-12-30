"""Revision rules ported from the experimental Rust policy."""

import re

TRUST = {
    "user_explicit": 1,
    "user_correction": 1,
    "conversation": 0.85,
    "system": 0.8,
    "reflection": 0.7,
    "agent_inferred": 0.6,
    "heartbeat": 0.45,
}


def normalize(text):
    return " ".join(text.lower().split())


# Strip only anchored greetings and explicit memory requests for matching.
# A final 我 belongs to the next clause unless it is followed by punctuation.
_INTRO = re.compile(
    r"^(?:(?:你好[呀啊]?|您好|嗨|哈喽|早上好|晚上好|hello\b|hi\b|"
    r"请?你?(?:帮我)?(?:记住|记一下|记下)(?:我(?=\s*[,，:：。]))?|"
    r"更正(?:一下)?|纠正(?:一下)?|刚才说错了|其实|"
    r"please remember(?: that)?|correction|actually)[\s,，:：。!！]*)+"
)
_MENTION = re.compile(
    r"例句|示例|举例|举个例子|举个栗子|例子|这句话|这句[话子]?是|"
    r"这段话|引用|造句|台词|翻译|开玩笑|假设|假如|比如|例如|"
    r"\b(?:example|quote|translate|sentence|hypothetical)\b"
)


def asks_name(text):
    return text in {"姓名", "名字", "用户 名称", "name"} or re.search(
        r"我是谁|我叫(什么|啥|谁)|我的姓名|我的名字|怎么称呼我|我的称呼|用户姓名|用户名|用户 名字|用户 姓名|用户身份|who am i|my name|user('s)? name",
        text,
    )


def states_name(text):
    text = _INTRO.sub("", text)
    if (
        _MENTION.search(text)
        or text.endswith(("?", "？", "吗"))
        or re.search(
            r"我叫(什么|啥|谁|你|他|她|它)|叫我起床|不要叫我|别叫我|[他她]叫我|让我叫|名字[是叫](什么|啥)|my name is not ",
            text,
        )
    ):
        return False
    return re.search(
        r"(^叫我|我的?(?:名字|姓名)(?:[是叫为]|改[成为])|我(?:现在|其实|改|现在改)?叫|请叫我|可以叫我|以后叫我|今后叫我|用户叫|用户的名字是|my name is |call me |user's name is )\s*[^\W_]",
        text,
    )


def classify(t):
    if states_name(t):
        return "semantic", None
    kind = "semantic"
    if re.search("remi|desktop pet|our relationship|shared|桌宠|我们之间|给你取名", t):
        kind = "relationship"
    elif re.search(
        "today|yesterday|tomorrow|last week|recently|今天|昨天|明天|上周|最近|正在|准备",
        t,
    ):
        kind = "episodic"
    days = (
        2
        if re.search("tomorrow|明天", t)
        else 1
        if re.search("today|今天|tonight|今晚", t)
        else 14
        if re.search("this week|本周|这周|next week|下周", t)
        else None
    )
    return kind, days


def worth(t):
    if _MENTION.search(t) or (asks_name(t) and not states_name(t)):
        return False
    return (
        (3 if states_name(t) else 4) <= sum(c.isalnum() for c in t) <= 2000
        and not t.endswith(("?", "？"))
        and t
        not in {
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
        }
        and not re.search("user greeted|用户打了招呼", t)
    )


def owner(t):
    known = prior = None
    for clause in re.findall(r"[^，,。.!！；;]+[，,。.!！；;]?", t):
        previous, prior = prior, None
        verb = re.search(
            "喜欢|偏好|偏爱|最爱|爱喝|爱吃|爱听|喝|吃| prefer| like| drink| eat| love| favou?rite",
            clause,
        )
        if not verb:
            continue
        prefix = clause[: verb.start()].strip()
        name = prefix
        while name:
            stem = re.sub(
                r"(不再|现在|一直|已经|如今|后来|改成|改为|改|最|更|很|不| now| really| doesn't| don't| no longer|'s|的)$",
                "",
                name,
            ).rstrip()
            if stem == name:
                break
            name = stem
        if not name and prefix:
            name = previous
        elif name in ("我", "本人", "用户", "i", "my", "user", "the user"):
            name = "我"
        elif name in ("他", "她", "它", "他们", "她们", "he", "she", "they"):
            return None
        else:
            name = re.sub(r"^(我的|我|用户的|my |the user's )", "", name).strip()
        if not name or (known and known != name):
            return None
        known = name
        if clause.endswith(("，", ",")):
            prior = name
    return known


def revision_key(t):
    t = _INTRO.sub("", t)
    if states_name(t):
        return ("name", None)
    if re.search("coffee|tea|咖啡|茶|espresso|latte", t) and re.search(
        "drink|prefer|like|favorite|喝|喜欢|偏好|最爱", t
    ):
        slot = "beverage"
    elif re.search("cat|猫", t) and re.search("name|叫|名字", t):
        return ("cat", None)
    elif re.search("dog|狗", t) and re.search("name|叫|名字", t):
        return ("dog", None)
    elif re.search("lives? in|住在|居住", t):
        return ("residence", None)
    elif re.search("works? as|职业|工作是", t):
        return ("occupation", None)
    elif re.search("colou?r|颜色", t):
        slot = "color"
    elif re.search("music|song|音乐|歌", t):
        slot = "music"
    elif re.search("food|dish|吃|食物|菜", t):
        slot = "food"
    elif re.search("fruit|mango|peach|水果|芒果|桃", t) and re.search(
        "prefer|like|favorite|喜欢|偏好|最爱", t
    ):
        slot = "fruit"
    else:
        return None
    subject = owner(t)
    return (slot, subject) if subject else None


# Only a direct statement from this turn may authorize a revision. In
# particular, finding "我叫" somewhere inside reported speech is insufficient.
_NAME = re.compile(
    r"(?:我(?:不叫|不是)[^，,。]{1,16}了?[，,]\s*)?"
    r"(?:我(?:现在|其实|改|现在改)?叫|我的?(?:名字|姓名)(?:是|叫|为|改成|改为)|"
    r"(?:请|以后|今后|你?可以|以后请|你以后可以)?叫我|(?:请)?把我的(?:名字|姓名)改[成为]|"
    r"my name is |(?:please )?call me )\s*"
    r"[^\W_][\w·'-]{0,31}(?: [a-z'-]{1,32}){0,3}(?:[，,](?:不是|不叫)[^，,。]{1,16})?[。.!！]?"
)
_UNCERTAIN = re.compile(
    r"""[?？“”"‘’「」『』`]|(?:吗|么|呢|吧)[。！!]*$|什么|怎么|是否|谁|为啥|叫啥|是啥|哪里|在哪|能不能|"""
    r"如果|可能|不要|别改|别记|不是说|是不是|还是|"
    r"你记得|还记得|告诉我|请问|你觉得|你猜|对不对|是不是真的|"
    r"\b(?:if|suppose|maybe|what|how|who|why|whether|do not|don't change)\b|"
    r"^(?:is|are|am|do|does|did|can|could|would|should|was|were)\b"
)


def is_statement(user):
    text = normalize(user or "")
    return bool(text and not _MENTION.search(text) and not _UNCERTAIN.search(text))


def direct_key(content):
    """Return the attribute and owner only when this sentence can revise it."""
    t = _INTRO.sub("", normalize(content))
    if not is_statement(t):
        return None
    if _NAME.fullmatch(t) and states_name(t):
        return ("name", None)
    key = revision_key(t)
    if not key or key[0] == "name":
        return None
    if key[1]:
        # Preference keys already distinguish owners, including omitted
        # subjects within a single sentence.
        return key
    # Other legacy fact keys have no owner. Only match personal statements.
    patterns = {
        "residence": r"(?:我(?:现在|目前)?(?:居)?住在|i (?:now )?live in )",
        "occupation": r"(?:我的?(?:职业|工作)是|i work as )",
        "cat": r"(?:我(?:家|的)?(?:小)?猫(?:的名字)?(?:是|叫)|my cat(?:'s name is| is named) )",
        "dog": r"(?:我(?:家|的)?(?:小)?狗(?:的名字)?(?:是|叫)|my dog(?:'s name is| is named) )",
    }
    if re.fullmatch(patterns[key[0]] + r"[^,，。.!！;；]+[。.!！]?", t):
        return key
    return None
