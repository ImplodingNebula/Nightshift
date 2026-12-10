"""The knowledge base: runbooks, past incident write-ups, service notes and policies.

Each markdown file is split at its `## ` headings into passages. A search scores every passage with
BM25 (keyword overlap) and, when the provider offers embeddings, blends that 50/50 with embedding
similarity. If embeddings fail for any reason the search carries on with keywords only.
"""
import hashlib
import json
import logging
import math
import re
from collections import Counter
from pathlib import Path

from . import llm
from .config import get_settings

log = logging.getLogger("nightshift")


def tokens(text: str) -> list[str]:
    return re.findall(r"[a-z0-9_]+", text.lower())


def bm25(query: str, docs: list[str], k1: float = 1.5, b: float = 0.75) -> list[float]:
    """Plain BM25 score of every doc against the query."""
    toks = [tokens(d) for d in docs]
    avg = (sum(len(t) for t in toks) / len(toks)) or 1
    df = Counter(w for t in toks for w in set(t))
    n = len(docs)
    scores = []
    for t in toks:
        tf = Counter(t)
        score = 0.0
        for w in set(tokens(query)):
            if w not in tf:
                continue
            idf = math.log(1 + (n - df[w] + 0.5) / (df[w] + 0.5))
            score += idf * tf[w] * (k1 + 1) / (tf[w] + k1 * (1 - b + b * len(t) / avg))
        scores.append(score)
    return scores


def to_unit(values: list[float]) -> list[float]:
    """Scale to 0-1 (min-max). All-equal lists become all zeros."""
    lo, hi = min(values), max(values)
    return [0.0 if hi == lo else (v - lo) / (hi - lo) for v in values]


def cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na, nb = math.sqrt(sum(x * x for x in a)), math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


def parse(text: str) -> tuple[dict, list[dict]]:
    """Split a document into its front matter and its `## ` sections."""
    meta = {}
    body = text
    match = re.match(r"^---\s*\n(.*?)\n---\s*\n", text, re.S)
    if match:
        body = text[match.end():]
        for line in match.group(1).splitlines():
            if ":" in line:
                key, value = line.split(":", 1)
                meta[key.strip()] = value.strip()
    sections = []
    for block in re.split(r"^##\s+", body, flags=re.M)[1:]:
        heading, _, rest = block.partition("\n")
        if rest.strip():
            sections.append({"heading": heading.strip(), "text": rest.strip()})
    return meta, sections


class KnowledgeBase:
    def __init__(self, folder: Path):
        self.docs: dict[str, dict] = {}
        self.passages: list[dict] = []
        self.embeddings_down = False
        self.mode = "keywords"
        for path in sorted(folder.glob("*.md")):
            self.add(path.read_text(encoding="utf-8"))

    def add(self, text: str) -> str:
        """Index one markdown document and return its id."""
        meta, sections = parse(text)
        doc_id = meta.get("id") or f"doc-{len(self.docs) + 1}"
        self.passages = [p for p in self.passages if p["doc"] != doc_id]
        self.docs[doc_id] = {**meta, "id": doc_id, "sections": sections}
        for number, section in enumerate(sections, start=1):
            self.passages.append({
                "ref": f"KB:{doc_id}#{number}", "doc": doc_id, "title": meta.get("title", doc_id),
                "kind": meta.get("kind", "note"), "service": meta.get("service", ""),
                "updated": meta.get("updated", ""), "heading": section["heading"], "text": section["text"],
                "body": f"{meta.get('title', doc_id)} - {section['heading']}\n{section['text']}"})
        return doc_id

    def listing(self) -> list[dict]:
        return [{k: d.get(k, "") for k in ("id", "title", "kind", "service", "updated", "owner")}
                | {"sections": len(d["sections"])} for d in self.docs.values()]

    def read(self, doc_id: str) -> dict | None:
        doc = self.docs.get(doc_id)
        if not doc:
            return None
        return {**{k: v for k, v in doc.items() if k != "sections"},
                "sections": [{"ref": f"KB:{doc_id}#{n}", **s} for n, s in enumerate(doc["sections"], start=1)]}

    def passage(self, ref: str) -> dict | None:
        return next((p for p in self.passages if p["ref"] == ref), None)

    def _embed_cached(self, texts: list[str]) -> list[list[float]]:
        s = get_settings()
        path = s.data_dir / "cache" / f"embeddings-{s.provider}-{(s.embed_model or '').replace('/', '_')}.json"
        cache = {}
        if path.exists():
            try:
                cache = json.loads(path.read_text(encoding="utf-8"))
            except ValueError:
                cache = {}
        keys = [hashlib.sha1(t.encode("utf-8")).hexdigest() for t in texts]
        missing = [(k, t) for k, t in zip(keys, texts) if k not in cache]
        # In small batches, saved as they arrive: if the provider's per-minute limit cuts a batch off,
        # what was embedded is kept and the next start carries on from there.
        for start in range(0, len(missing), 40):
            batch = missing[start:start + 40]
            for (k, _), vec in zip(batch, llm.embed([t for _, t in batch])):
                cache[k] = vec
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(cache), encoding="utf-8")
        return [cache[k] for k in keys]

    def warm(self, pause: float = 30.0) -> int:
        """Embeds every passage ahead of time, pausing between batches to stay under per-minute limits."""
        import time
        bodies = [p["body"] for p in self.passages]
        for start in range(0, len(bodies), 40):
            before = time.time()
            self._embed_cached(bodies[start:start + 40])
            if start + 40 < len(bodies) and time.time() - before > 0.5:
                time.sleep(pause)
        return len(bodies)

    def search(self, query: str, limit: int = 5, kind: str | None = None) -> list[dict]:
        """The best passages for the query, each with the score parts that ranked it."""
        pool = [p for p in self.passages if not kind or p["kind"] == kind]
        if not pool:
            return []
        keyword = to_unit(bm25(query, [p["body"] for p in pool]))
        scores, semantic = keyword, None
        if llm.embeddings_available() and not self.embeddings_down:
            try:
                vecs = self._embed_cached([p["body"] for p in pool] + [query])
                semantic = to_unit([cosine(v, vecs[-1]) for v in vecs[:-1]])
                scores = [0.5 * a + 0.5 * b for a, b in zip(keyword, semantic)]
                self.mode = "hybrid"
            except Exception as exc:
                self.embeddings_down = True
                self.mode = "keywords"
                log.warning("embeddings unavailable, using keyword search only: %s", exc)
        order = sorted(range(len(pool)), key=lambda i: -scores[i])[:max(1, min(limit, 8))]
        return [{"ref": pool[i]["ref"], "doc": pool[i]["doc"], "title": pool[i]["title"],
                 "kind": pool[i]["kind"], "service": pool[i]["service"], "updated": pool[i]["updated"],
                 "heading": pool[i]["heading"], "text": pool[i]["text"], "score": round(scores[i], 3),
                 "keyword": round(keyword[i], 3),
                 "semantic": round(semantic[i], 3) if semantic else None}
                for i in order if scores[i] > 0.05]


if __name__ == "__main__":
    # python -m app.kb   embeds the whole knowledge base once, so search is hybrid from the first run
    kb = KnowledgeBase(get_settings().data_dir / "kb")
    print(f"embedded {kb.warm()} passages")

