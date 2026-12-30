import re
from collections import Counter

from ..clock import DAY
from ..database import dump
from . import policy
from .retrieval import rank

VERSION = "evolving-memory-v1"


class MemoryDenied(ValueError):
    """Model input cannot authorize manual edits or select a different owner."""


class Memory:
    def __init__(self, db):
        self.db = db

    def log(self, op, key=None, label=None, related=(), event=None, **detail):
        self.db.add(
            "operation",
            operation=op,
            memoryId=key,
            reasonLabel=label,
            sourceEventId=event,
            timestamp=self.db.now(),
            relatedMemoryIdsJson=dump(related),
            detailJson=dump(detail),
        )

    def expire(self):
        now = self.db.now()
        expired = self.db.sql.execute(
            """UPDATE memories INDEXED BY memories_expiry SET status='outdated',updated_at=?
            WHERE status='active' AND valid_to<=? RETURNING id""",
            (now, now),
        )
        for (key,) in expired:
            self.log("UPDATE", key, "validity_expired")

    def active(self):
        self.expire()
        return list(self.db.select("memory", "status='active'"))

    def previous(self, text, kind, key):
        # Exact duplicates have priority over the newest matching revision key.
        # Keep only one ID while scanning, not a decoded copy of the whole ledger.
        self.expire()
        previous = None
        for ident, stored_kind, content in self.db.sql.execute(
            "SELECT id,kind,content FROM memories WHERE status='active' ORDER BY seq DESC"
        ):
            normalized = policy.normalize(content)
            if normalized == text:
                return self.db.get("memory", ident), True
            if (
                not previous
                and key
                and stored_kind == kind
                and policy.revision_key(normalized) == key
            ):
                previous = ident
        return (self.db.get("memory", previous) if previous else None), False

    def change(self, row, **fields):
        return self.db.put(
            "memory", row["id"], {**row, **fields, "updatedAt": self.db.now()}
        )

    def grounded(self, action, user, event, *, target=None):
        """The only write path for model actions and tools. Never call inspect/edit here."""
        if not policy.is_statement(user):
            raise MemoryDenied
        source = action.get("sourceType", "user_explicit" if target else None)
        if source not in (None, "user_explicit", "agent_inferred"):
            raise MemoryDenied
        explicit = source == "user_explicit"
        content = user if explicit else action["content"]
        key = policy.revision_key(policy.normalize(content))
        # The model may propose unconfirmed observations, never a replacement
        # for a keyed fact. Explicit candidates use the actual utterance.
        if key and (not explicit or policy.direct_key(content) != key):
            raise MemoryDenied
        if target and (not explicit or not key):
            raise MemoryDenied
        return self.write(
            content,
            "user_explicit" if explicit else "agent_inferred",
            event,
            target=target,
            from_turn=True,
        )

    def write(self, content, source, event, *, target=None, from_turn=False):
        now = self.db.now()
        text = policy.normalize(content)
        kind, days = policy.classify(text)
        key = policy.revision_key(text)
        prev = None
        decision, label = "IGNORE", "low_value"
        current = None
        metadata = dict(
            sourceType=source,
            validFrom=now if days else None,
            validTo=now + days * DAY if days else None,
        )
        if policy.worth(text):
            prev, duplicate = self.previous(text, kind, key)
            if target and (not prev or prev["id"] != target):
                raise MemoryDenied
            if (
                from_turn
                and prev
                and not duplicate
                and policy.direct_key(prev["content"]) != key
            ):
                raise MemoryDenied
            current = prev
            changed = re.search(
                "no longer|don't|doesn't|not anymore|now prefer|changed|不再|不喜欢|改成|现在更|不要",
                text,
            )
            fields = dict(
                content=content.strip(),
                sourceRef=event,
                kind=kind,
                **metadata,
                importance={"semantic": 0.7, "relationship": 0.75, "episodic": 0.6}[
                    kind
                ],
                confidence={
                    "user_explicit": 1,
                    "user_correction": 1,
                    "conversation": 0.85,
                    "system": 0.85,
                    "heartbeat": 0.5,
                }.get(source, 0.7),
            )
            if duplicate:
                label = "duplicate"
            elif prev and policy.TRUST[source] < policy.TRUST[prev["sourceType"]]:
                label = "lower_reliability_conflict"
            elif (
                prev
                and not changed
                and key[0] != "name"
                and not key[1]
                and policy.normalize(prev["content"]) in text
            ):
                decision, label = "UPDATE", "stable_fact_enrichment"
                for name in ("importance", "confidence"):
                    fields[name] = max(prev[name], fields[name])
                current = self.change(prev, **fields)
            else:
                current = self.db.add(
                    "memory",
                    status="active",
                    createdAt=now,
                    updatedAt=now,
                    accessCount=0,
                    pinned=False,
                    **fields,
                )
                decision, label = "ADD", "durable_candidate"
                if prev:
                    self.change(prev, status="outdated")
                    decision, label = "SUPERSEDE", "same_slot_new_value"
                    for relation in (
                        ["supersedes", "contradicts"] if changed else ["supersedes"]
                    ):
                        self.db.add(
                            "relation",
                            sourceId=current["id"],
                            targetId=prev["id"],
                            relation=relation,
                            createdAt=now,
                        )
        if target and decision == "IGNORE":
            raise MemoryDenied
        related = [prev["id"]] if prev else []
        self.log(decision, current and current["id"], label, related, event, **metadata)
        return dict(
            decision=decision,
            reason=label,
            memory=current,
            lifecycle=dict(
                operation=decision,
                memoryType=kind,
                content=content,
                metadata=metadata,
                relatedMemoryIds=related,
                reasonLabel=label,
            ),
        )

    def retrieve(self, query, limit=6):
        self.expire()
        now = self.db.now()
        candidates = (
            dict(
                id=key,
                content=text,
                updatedAt=updated,
                importance=importance,
                confidence=confidence,
                sourceType=source,
            )
            for key, text, updated, importance, confidence, source in self.db.sql.execute("""
                SELECT id,content,updated_at,importance,confidence,source_type FROM memories
                WHERE status='active' AND source_type!='heartbeat' ORDER BY seq DESC""")
        )
        best = rank(candidates, query, now, limit)
        selected = [self.db.get("memory", r["id"]) for r in best]
        self.db.sql.executemany(
            """UPDATE memories SET last_accessed_at=?,access_count=access_count+1
            WHERE id=?""",
            [(now, r["id"]) for r in selected],
        )
        self.log("RETRIEVE", related=[r["id"] for r in selected])
        return selected

    def relationship(self):
        self.expire()
        trusted = [k for k, score in policy.TRUST.items() if score >= 0.8]
        marks = ",".join("?" for _ in trusted)
        summary = ""
        for (content,) in self.db.sql.execute(
            f"""
            SELECT content FROM memories WHERE status='active' AND kind='relationship'
            AND source_type IN ({marks}) ORDER BY seq DESC""",
            trusted,
        ):
            summary += ("\n" if summary else "") + content
            if len(summary) >= 2000:
                break
        return summary[:2000]

    def consolidate(self):
        seen = {}
        merged = 0
        for row in reversed(self.active()):
            key = policy.normalize(row["content"])
            if key in seen:
                self.change(row, status="merged")
                self.db.add(
                    "relation",
                    sourceId=row["id"],
                    targetId=seen[key],
                    relation="merged_into",
                    createdAt=self.db.now(),
                )
                self.log("CONSOLIDATE", row["id"], "exact_duplicate_merge", [seen[key]])
                merged += 1
            else:
                seen[key] = row["id"]
        return merged

    def viewer(self, filters=None, limit=100):
        filters = filters or {}
        self.expire()
        counts = Counter(
            dict(
                self.db.sql.execute(
                    "SELECT status,count(*) FROM memories GROUP BY status"
                )
            )
        )
        criteria = ["1"]
        params = []
        for field in ("kind", "status"):
            if filters.get(field):
                criteria.append(field + "=?")
                params.append(filters[field])
        query = (filters.get("query") or "").strip().lower()
        if query:
            criteria.append("instr(unicode_lower(content),?)>0")
            params.append(query)
        selected = list(self.db.select("memory", " AND ".join(criteria), params))
        return dict(
            memories=selected,
            operations=self.db.rows("operation", limit),
            policyVersion=VERSION,
            counts=dict(
                total=sum(counts.values()),
                **{s: counts[s] for s in ("active", "outdated", "archived", "merged")},
            ),
        )

    def inspect(self, command, key, edit=None):
        row = self.db.get("memory", key)
        if not row:
            raise ValueError("Memory not found")
        if command in ("get_memory_detail", "delete_memory"):
            links = "source_id=? OR target_id=?"
            relevant = """memory_id=? OR EXISTS (
                SELECT 1 FROM json_each(related_memory_ids_json) WHERE value=?)"""
            if command == "get_memory_detail":
                return dict(
                    memory=row,
                    relations=list(self.db.select("relation", links, (key, key))),
                    operations=list(
                        self.db.select("operation", relevant, (key, key), limit=100)
                    ),
                )
            relations = self.db.sql.execute(
                "DELETE FROM memory_relations WHERE " + links, (key, key)
            ).rowcount
            operations = self.db.sql.execute(
                "DELETE FROM memory_operations WHERE " + relevant, (key, key)
            ).rowcount
            self.db.remove("memory", key)
            self.log("USER_DELETE", label="user_delete", deletedMemoryId=key)
            return dict(
                deletedId=key,
                operationsDeleted=operations,
                relationsDeleted=relations,
            )
        if command == "edit_memory":
            content = edit["content"].strip()
            kind = edit.get("kind", row["kind"])
            if not 1 <= len(content) <= 2000 or kind not in (
                "semantic",
                "episodic",
                "relationship",
            ):
                raise ValueError("Invalid edit")
            fields = dict(
                content=content,
                kind=kind,
                sourceType="user_correction",
                sourceRef="memory-inspector",
                confidence=row["confidence"],
            )
            for k in ("confidence", "importance"):
                if k in edit:
                    if not 0 <= edit[k] <= 1:
                        raise ValueError("Invalid edit")
                    fields[k] = edit[k]
            op = "USER_EDIT"
        elif command == "restore_memory" and row["status"] == "archived":
            op, fields = "RESTORE", dict(status="active")
        elif command == "archive_memory":
            op, fields = "ARCHIVE", dict(status="archived")
        elif command == "pin_memory":
            if row["pinned"]:
                return row
            op, fields = (
                "PIN",
                dict(pinned=True, importance=min(1, row["importance"] + 0.2)),
            )
        else:
            raise ValueError("Invalid memory action")
        if op == "USER_EDIT":
            self.log(
                op, key, "user_correction", [key], before=row, after={**row, **fields}
            )
        else:
            self.log(op, key, "user_" + op.lower())
        return self.change(row, **fields)
