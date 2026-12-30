import asyncio
import json
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from .database import dump


class ProviderError(Exception):
    pass


def base(raw):
    value = (
        raw.strip()
        .rstrip("/")
        .removesuffix("/chat/completions")
        .removesuffix("/models")
        .rstrip("/")
    )
    url = urlsplit(value)
    if (
        url.scheme not in ("http", "https")
        or not url.hostname
        or url.username is not None
        or url.query
        or url.fragment
        or "\\" in value
    ):
        raise ProviderError("请填写不含凭证、查询参数和片段的接口地址")
    if url.scheme == "http" and url.hostname not in ("localhost", "127.0.0.1", "::1"):
        raise ProviderError("远程接口必须使用 HTTPS")
    if url.hostname == "api.openai.com" and not url.path:
        value += "/v1"
    return value


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def request(endpoint, key, body=None):
    headers = {"Content-Type": "application/json"}
    if key:
        headers["Authorization"] = "Bearer " + key
    req = Request(endpoint, data=dump(body).encode() if body else None, headers=headers)
    try:
        with build_opener(NoRedirect).open(req, timeout=60) as response:
            return json.loads(response.read(4 * 1024 * 1024))
    except HTTPError as exc:
        raise ProviderError(f"模型接口 HTTP {exc.code}") from None
    except (OSError, ValueError):
        raise ProviderError("模型接口连接失败或响应无效") from None


class Provider:
    def __init__(self, p, m, key):
        self.name = p["displayName"]
        self.model = m["modelId"]
        self.kind = p["type"]
        self.url = p["baseUrl"]
        self.key = key

    async def complete(self, messages):
        if self.kind == "codex":
            from .codex import run

            return await run(model=self.model, messages=messages)
        result = await asyncio.to_thread(
            request,
            base(self.url) + "/chat/completions",
            self.key,
            dict(model=self.model, messages=messages),
        )
        try:
            content = result["choices"][0]["message"]["content"]
            if not isinstance(content, str):
                raise TypeError
            usage = result.get("usage") or {}
            return dict(
                content=content,
                inputTokens=usage.get("prompt_tokens"),
                outputTokens=usage.get("completion_tokens"),
            )
        except (KeyError, TypeError, IndexError, AttributeError):
            raise ProviderError("模型未返回文本") from None


def saved_key(db, provider):
    if provider["type"] != "openai-compatible" or not provider.get(
        "credentialConfigured"
    ):
        return None
    # A restored catalog alone must never redirect another endpoint's key.
    row = db.sql.execute(
        "SELECT endpoint FROM vault.credentials WHERE provider_id=?", (provider["id"],)
    ).fetchone()
    if not row or not row[0] or base(row[0]) != base(provider["baseUrl"]):
        raise ProviderError("本机凭证缺失或接口不匹配，请重新设置密钥")
    return db.get("credential", provider["id"])


def selected(db):
    cat = db.setting("catalog")
    for p in cat["providers"]:
        if p["id"] == cat.get("activeProviderId") and p["enabled"]:
            for m in p["models"]:
                if m["id"] == cat.get("activeModelId") and m["enabled"]:
                    return Provider(p, m, saved_key(db, p))
    raise ProviderError("请先在设置中选择模型，或运行 remi configure")


def configure(db, command, args):
    cat = db.setting("catalog")
    providers = cat["providers"]
    key = (
        args["provider"]["id"] if command == "save_provider" else args.get("providerId")
    )
    saved = next((p for p in providers if p["id"] == key), None)
    if command == "get_provider_catalog":
        return cat
    if not key or not saved and command != "save_provider":
        raise ProviderError("未找到服务商")
    if command == "save_provider":
        p = args["provider"]
        if p["type"] == "openai-compatible":
            base(p["baseUrl"])
        elif p["type"] != "codex" or p["baseUrl"]:
            raise ProviderError("服务商类型无效")
        configured = bool(saved and saved["credentialConfigured"])
        if configured and (
            p["type"] != saved["type"] or base(p["baseUrl"]) != base(saved["baseUrl"])
        ):
            raise ProviderError("已保存的密钥只用于原接口，请先移除密钥")
        clean = {k: p[k] for k in ("id", "displayName", "type", "baseUrl", "enabled")}
        clean["models"] = [
            {k: m[k] for k in ("id", "modelId", "displayName", "enabled")}
            for m in p["models"]
        ]
        clean["credentialConfigured"] = configured
        if saved:
            providers[providers.index(saved)] = clean
        else:
            providers.append(clean)
    elif command == "delete_provider":
        providers.remove(saved)
        db.remove("credential", key)
    elif command == "set_active_model":
        if not saved["enabled"] or not any(
            m["enabled"] and m["id"] == args["modelId"] for m in saved["models"]
        ):
            raise ProviderError("请选择已启用的模型")
        cat.update(activeProviderId=key, activeModelId=args["modelId"])
    elif command == "remove_provider_credential":
        db.remove("credential", key)
        saved["credentialConfigured"] = False
    elif command in ("set_provider_credential", "replace_provider_credential"):
        secret = args["apiKey"].strip()
        if (
            saved["type"] != "openai-compatible"
            or not secret
            or not secret.isascii()
            or not secret.isprintable()
        ):
            raise ProviderError("密钥格式无效")
        if saved["credentialConfigured"] != (command == "replace_provider_credential"):
            raise ProviderError("密钥状态已变化，请刷新")
        db.put("credential", key, secret)
        saved["credentialConfigured"] = True
    else:
        raise ValueError("Unknown command")
    if not any(
        p["id"] == cat.get("activeProviderId")
        and p["enabled"]
        and any(
            m["id"] == cat.get("activeModelId") and m["enabled"] for m in p["models"]
        )
        for p in providers
    ):
        cat.pop("activeProviderId", None)
        cat.pop("activeModelId", None)
    return db.put("config", "catalog", cat)


async def models(db, args):
    url = base(args["baseUrl"])
    key = args.get("apiKey")
    if not key:
        p = next(
            (
                p
                for p in db.setting("catalog")["providers"]
                if p["id"] == args["providerId"]
            ),
            None,
        )
        if p and p["credentialConfigured"]:
            if base(p["baseUrl"]) != url:
                raise ProviderError("密钥只用于原接口")
            key = saved_key(db, p)
    response = await asyncio.to_thread(request, url + "/models", key)
    rows = (
        response
        if isinstance(response, list)
        else response.get("data") or response.get("models", [])
    )
    return directory(rows)


def directory(rows, codex=False):
    result = {}
    for item in rows:
        if isinstance(item, str):
            item = {"id": item}
        if (
            not isinstance(item, dict)
            or item.get("hidden")
            or codex
            and item.get("inputModalities")
            and "text" not in item["inputModalities"]
        ):
            continue
        keys = (
            ("model", "id")
            if codex
            else ("id", "model_id", "model", "model_name", "name")
        )
        key = next(
            (
                item[k].strip()
                for k in keys
                if isinstance(item.get(k), str) and item[k].strip()
            ),
            None,
        )
        if key and key.isprintable() and len(key) <= 512:
            result[key] = dict(
                id=key,
                name=item.get("displayName") or item.get("name") or key,
                isDefault=bool(item.get("isDefault")),
            )
    return list(result.values())


class Scripted:
    name = "Offline"
    model = "scripted"

    def __init__(self, replies):
        self.replies = iter(replies)
        self.requests = []

    async def complete(self, messages):
        self.requests.append(messages.copy())
        raw = next(self.replies, None)
        if raw is None:
            raise ProviderError("离线预设已用完")
        return dict(content=raw if isinstance(raw, str) else dump(raw))
