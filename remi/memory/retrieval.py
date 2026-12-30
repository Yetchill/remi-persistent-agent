import heapq
import itertools
import re

from ..clock import DAY
from .policy import TRUST, asks_name, normalize, states_name


def terms(text):
    tokens = set(re.findall(r"[^\W_]+", text.lower()))
    pairs = set()
    for word in tokens:
        if word.isascii() and len(word) > 3 and word.endswith("s"):
            pairs.add(word.rstrip("s"))
        for a, b in itertools.pairwise(word):
            if not a.isascii() and not b.isascii():
                pairs.add(a + b)
    return tokens | pairs


def rank(rows, query, now, limit):
    q = normalize(query)
    identity = asks_name(q)
    keys = terms(q)
    ambient = q == "agent_heartbeat"
    limit = max(1, min(8, limit))
    scored = []
    sequence = itertools.count(0, -1)
    for row in rows:
        source = row["sourceType"]
        trust = TRUST.get(source, 0.5)
        if source == "heartbeat" or ambient and trust < 0.8:
            continue
        age = max(0, now - row["updatedAt"]) / DAY
        recent = 1 / (1 + age / 30)
        importance = row["importance"]
        confidence = row["confidence"]
        if ambient:
            score = 0.3 * recent + 0.3 * importance + 0.25 * confidence + 0.15 * trust
        else:
            if identity:
                if trust < 1 or not states_name(normalize(row["content"])):
                    continue
                relevance = 1
            else:
                relevance = len(keys & terms(row["content"])) / max(1, len(keys))
            if relevance < 0.05:
                continue
            score = (
                0.5 * relevance
                + 0.15 * recent
                + 0.15 * importance
                + 0.1 * confidence
                + 0.1 * trust
            )
        # Descending sequence preserves the original stable tie order.
        entry = (score, next(sequence), row)
        if len(scored) < limit:
            heapq.heappush(scored, entry)
        else:
            heapq.heappushpop(scored, entry)
    return [r for _, _, r in sorted(scored, reverse=True)]
