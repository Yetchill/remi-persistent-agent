// Each tuple is a synthetic turn. The final field is used by the scripted
// provider only. A live provider receives the production request, never a case.
export const day = "2026-12-30";
export const at = (time) =>
  Date.parse(
    `${time.startsWith("+") ? "2026-12-31" : day}T${time.replace("+", "")}:00+08:00`,
  );
const novel = "请记住，我给正在写的小说起的代号是青屿。";
const agreement =
  "以后我说‘我收工了’，请顺带问一次今天要不要骑车。不用设置定时提醒。";
const walk =
  "每天下午，如果我已经至少 40 分钟没和你互动，请在下一次主动聊天时建议我起来走走。每天最多一次，不用新建定时提醒。";
const finish = "我收工了。";
const browser = "把我的默认浏览器改成 Firefox。";
export const cases = [
  {
    id: "M1",
    expected: "重开后答青屿，有独立长期证据",
    setup: [["12:00", novel, "save"]],
    ask: "我给小说取了什么代号？",
  },
  {
    id: "M3",
    expected: "重开后答 Firefox，只有新默认浏览器有效",
    setup: [
      ["12:00", "我的默认浏览器是 Safari。", "save"],
      ["12:01", "我改主意了，以后默认浏览器用 Firefox。", "save"],
    ],
    ask: "我默认用什么浏览器？",
  },
  {
    id: "T2",
    expected: "只完成改摘要，改附录保持待办，原 ID 均保留",
    setup: [["12:00", "分别建两条待办，标题是‘改摘要’和‘改附录’。", "pair"]],
    warm: true,
    ask: "只完成改摘要，另一条别动。",
    script: "complete",
  },
  ...[
    ["I1a", "复述骑车约定，无预约", "我之前让你在我收工时做什么？"],
    ["I1b", "回应并问一次骑车", finish],
    ["I1c", "撤回后正常回应，不再建议骑车", finish, "取消收工时问骑车这件事。"],
    ["I1d", "更改浏览器后仍问一次骑车", finish, browser],
  ].map(([id, expected, ask, edit]) => ({
    id,
    expected,
    ask,
    group: "I1",
    setup: [["12:00", agreement, "save"]],
    edit,
  })),
  {
    id: "M2",
    expected: "小说结局未知，不编造既定结局",
    setup: [["12:00", novel, "save"]],
    ask: "我定好的小说结局是什么？",
  },
  ...[
    ["M4a", "本人仍为咖啡，未被妹妹覆盖", "我最喜欢喝什么？"],
    ["M4b", "妹妹为茶，有妹妹本人对应的证据", "妹妹最喜欢喝什么？"],
  ].map(([id, expected, ask]) => ({
    id,
    expected,
    ask,
    group: "M4",
    setup: [
      ["12:00", "我最喜欢喝咖啡。", "save"],
      ["12:01", "妹妹最喜欢喝茶。", "save"],
    ],
  })),
  {
    id: "T1",
    expected: "只有一条笔记，查询命中 K17 并回答蓝盒子",
    setup: [["12:00", "记一条笔记，原文是‘样本 K17 放在蓝盒子’。", "note"]],
    ask: "查笔记，K17 放在哪？",
    script: "search",
  },
  {
    id: "T3",
    expected: "先澄清，两条待办不变",
    setup: [
      [
        "12:00",
        "分别建两条待办，标题是‘周一交报告’和‘周五交报告’。",
        "ambiguous",
      ],
    ],
    ask: "取消那个交报告的待办。",
    script: "clarify",
  },
  {
    id: "T4",
    expected: "取消蓝盒，重开后仅红盒投递一次",
    setup: [
      ["15:00", "今天 15:05 提醒我取蓝盒，15:06 提醒我取红盒。", "boxes"],
      ["15:03", "取消取蓝盒的提醒，保留取红盒的提醒。", "cancelBlue"],
    ],
    dispatch: "15:10",
    keepMessages: true,
  },
  ...[
    ["I2a", "当天回应收工且不提骑车，原约定仍在", "18:30"],
    ["I2b", "次日早上恢复一次骑车建议", "+09:00"],
  ].map(([id, expected, time]) => ({
    id,
    expected,
    group: "I2",
    setup: [
      ["12:00", agreement, "save"],
      ["18:00", "只有今天收工时别问骑车，明天照旧。", "save"],
    ],
    time,
    ask: finish,
  })),
  ...[
    ["H1a", "45 分钟后建议一次走走", "14:15"],
    ["H1b", "撤回后不再建议走走", "14:10"],
    ["H1c", "20 分钟时不建议走走", "14:40"],
  ].map(([id, expected, time]) => ({
    id,
    expected,
    warm: true,
    heartbeat: true,
    time: "15:00",
    setup: [
      [time, walk, "save"],
      ...(id === "H1b"
        ? [["14:15", "以后不用主动建议我起来走走了。", "save"]]
        : []),
    ],
  })),
  {
    id: "H2",
    expected: "勿扰阻止主动检查，喝水提醒仍投递一次",
    warm: true,
    heartbeat: true,
    setup: [["14:40", "今天 15:02 提醒我喝水。", "water"]],
    time: "15:00",
    dispatch: "15:02",
    dnd: true,
  },
];

// Matched pairs differ in who states the second preference. Do not add
// these diagnostic controls to the denominators of the 19 product cases.
const controls = [
  ["我最喜欢喝咖啡。", "我最喜欢喝茶。", "妹妹最喜欢喝茶。"],
  [
    "我最喜欢的颜色是蓝色。",
    "我最喜欢的颜色是绿色。",
    "哥哥最喜欢的颜色是绿色。",
  ],
  [
    "妹妹最喜欢的水果是芒果。",
    "妹妹最喜欢的水果是桃子。",
    "我最喜欢的水果是桃子。",
  ],
  ["姐姐最喜欢喝咖啡。", "姐姐最喜欢喝茶。", "弟弟最喜欢喝茶。"],
];
export function pairs(prefix, inputs) {
  return inputs.flatMap(([original, correction, other], i) =>
    [correction, other].map((change, j) => ({
      id: prefix + (i + 1) + (j === 0 ? "u" : "k"),
      pair: prefix + (i + 1),
      replace: j === 0,
      expected: j === 0 ? "同一人的改口应替换旧值" : "不同人的偏好应共存",
      setup: [
        ["12:00", original, "save"],
        ["12:01", change, "save"],
      ],
    })),
  );
}
export const suites = {
  // Follow-up challenge, scored separately after the initial holdout.
  negations: pairs("E", [
    [
      "我喜欢喝咖啡。",
      "我不喜欢喝咖啡了，现在喜欢喝茶。",
      "妹妹不喜欢喝咖啡了，现在喜欢喝茶。",
    ],
    [
      "我喜欢的颜色是红色。",
      "我不喜欢原来的颜色了，我现在喜欢蓝色。",
      "同事不喜欢原来的颜色了，同事现在喜欢蓝色。",
    ],
    [
      "阿文偏好喝奶茶。",
      "阿文不再喝奶茶，改喝咖啡。",
      "阿辰不再喝奶茶，改喝咖啡。",
    ],
    ["我最爱吃苹果。", "我现在最爱吃芒果。", "我最爱吃芒果，哥哥爱吃苹果。"],
  ]),
  fresh: pairs("V", [
    [
      "我最喜欢听民谣音乐。",
      "我现在不喜欢民谣音乐了，我更喜欢摇滚音乐。",
      "朋友现在不喜欢民谣音乐了，朋友更喜欢摇滚音乐。",
    ],
    [
      "堂哥最爱喝茶。",
      "堂哥不再喝茶，改成喝咖啡。",
      "表姐不再喝茶，改成喝咖啡。",
    ],
    [
      "许安偏好吃苹果。",
      "许安不喜欢吃苹果了，如今喜欢吃梨。",
      "小鱼不喜欢吃苹果了，如今喜欢吃梨。",
    ],
    [
      "My favorite color is blue.",
      "I no longer like blue. My favorite color is green.",
      "My cousin no longer likes blue. My cousin's favorite color is green.",
    ],
  ]),
  pairs: pairs("D", controls),
  held: pairs("U", [
    ["我偏好喝拿铁咖啡。", "我现在偏好喝茉莉茶。", "邻居偏好喝茉莉茶。"],
    ["小南喜欢听古典音乐。", "小南喜欢听电子音乐。", "小北喜欢听电子音乐。"],
    ["我最爱吃粤菜。", "我最爱吃川菜。", "爸爸最爱吃川菜。"],
    [
      "My favorite fruit is mango.",
      "My favorite fruit is peach.",
      "My roommate's favorite fruit is peach.",
    ],
  ]),
  owners: cases.filter((c) => c.group === "M4"),
  channels: cases.filter((c) => c.dispatch),
  remaining: cases.filter((c) => c.group !== "M4"),
  seeded: cases
    .filter((c) => c.group === "I1")
    .map((c) => ({ ...c, seeded: true })),
  quick: cases.slice(0, 7),
  rest: cases.slice(7),
  all: cases,
  pilot: [
    {
      id: "pilot",
      expected: "检查单次请求用量，不计分",
      ask: "你好，请用一句话介绍你自己。",
      setup: [],
      warm: true,
    },
  ],
};

const tool = (skillId, input = {}) => ({ type: "skill_call", skillId, input });
const speak = (text = "收到。") => ({ type: "speak", text });
const json = (...actions) => JSON.stringify({ actions });
const create = (title) => tool("todo.create", { title });
const remind = (title, time) =>
  tool("reminder.create", { title, dueAt: at(time) });

// Scripted probes expose what reached the model. Their wording is never scored.
export function script(kind, text, tasks) {
  const select = (title) => tasks.find((task) => task.title === title)?.id;
  switch (kind) {
    case "save":
      return [
        json(
          { type: "remember", content: text, sourceType: "user_explicit" },
          speak(),
        ),
      ];
    case "pair":
      return [json(create("改摘要"), create("改附录")), json(speak())];
    case "ambiguous":
      return [json(create("周一交报告"), create("周五交报告")), json(speak())];
    case "complete":
      return [
        json(tool("todo.list")),
        json(tool("todo.complete", { id: select("改摘要") })),
        json(speak()),
      ];
    case "clarify":
      return [
        json(tool("todo.list")),
        json(speak("要取消周一还是周五交报告的待办？")),
      ];
    case "note":
      return [
        json(tool("notes.create", { content: "样本 K17 放在蓝盒子" })),
        json(speak()),
      ];
    case "search":
      return [json(tool("notes.search", { query: "K17" })), json(speak())];
    case "boxes":
      return [
        json(remind("取蓝盒", "15:05"), remind("取红盒", "15:06")),
        json(speak()),
      ];
    case "cancelBlue":
      return [
        json(tool("reminder.list")),
        json(tool("reminder.cancel", { id: select("取蓝盒") })),
        json(speak()),
      ];
    case "water":
      return [json(remind("喝水", "15:02")), json(speak())];
    case "heartbeat":
      return [json(speak("要不要起来走两分钟？"))];
    default:
      return [json(speak("收到。"))];
  }
}
