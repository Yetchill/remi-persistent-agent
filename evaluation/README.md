# Remi 离线评测

在仓库根目录运行以下命令。首次使用先按[运行指南](../ARCHITECTURE.md)安装依赖。

```sh
uv run --locked python -m evaluation.offline
```

`npm run eval:agent` 也会运行这一套 Python 评测。[回放程序](offline.py) 从[否定改口与留出样本](../docs/agent-evaluation/negations.csv)读取 G 组的 16 条输入，每条使用独立的内存数据库和预设模型回复。判定依据包括记忆内容、来源、旧记录的状态和替代关系。输出最后一行显示通过数。全程不读个人聊天、无需模型密钥。

## 历史实验

[实验摘要](../docs/remi-evaluation.md)、[旧版评测协议](protocol.md)和[逐例记录](../docs/agent-evaluation/README.md)保留了当时的条件和结果。它们不能代表当前版本对真实模型的评测结果。

需要运行旧版对照时，请在独立目录检出 `ffbdbd2`，参照该提交的[原始评测说明](https://github.com/Yetchill/remi-persistent-agent/blob/ffbdbd22eeebaa75b09ffaaa8d296508652a3f68/evaluation/README.md)。旧命令和 TypeScript、Rust 对照实现只在历史版本中提供。
