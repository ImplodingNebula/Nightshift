"""The incident board: the one shared record every agent reads from and writes to.

Agents never talk to each other directly. A finding, a theory, a task or a decision exists for the rest
of the crew only once it is on the board, which is also what the screen shows and what a saved run
replays.
"""
from dataclasses import asdict, dataclass, field

AGENTS = ("commander", "investigator", "librarian", "operator", "skeptic")
OPEN = ("pending", "running", "waiting")  # task statuses that are not finished


@dataclass
class Task:
    id: str
    title: str
    owner: str
    detail: str = ""
    service: str | None = None
    depends_on: list = field(default_factory=list)
    status: str = "pending"  # pending | running | waiting | done | failed | blocked | cancelled
    result: str = ""
    revision: int = 0  # which plan revision added it
    reason: str = ""  # why it was cancelled, when it was


@dataclass
class Hypothesis:
    id: str
    statement: str
    confidence: float = 0.3
    status: str = "open"  # open | confirmed | rejected
    service: str | None = None


@dataclass
class Evidence:
    id: str
    claim: str
    refs: list
    by: str
    task: str | None = None
    confidence: str = "medium"
    hypothesis: str | None = None
    stance: str = "neutral"  # supports | contradicts | neutral
    verified: bool = True  # False when a cited reference does not exist on the board
    missing_refs: list = field(default_factory=list)


@dataclass
class Approval:
    id: str
    kind: str  # action | status_update
    action: str
    service: str | None
    params: dict
    rationale: str
    risk: str
    rollback_plan: str
    refs: list
    by: str
    task: str | None
    status: str = "pending"  # pending | approved | modified | rejected | withdrawn
    note: str = ""
    outcome: str = ""


class Board:
    def __init__(self, objective: str):
        self.objective = objective
        self.constraints: list[str] = []  # what the human has told the crew, in their own words
        self.tasks: dict[str, Task] = {}
        self.hypotheses: dict[str, Hypothesis] = {}
        self.evidence: list[Evidence] = []
        self.refs: dict[str, dict] = {}  # every reference a tool has produced
        self.conflicts: list[dict] = []
        self.challenges: list[dict] = []
        self.approvals: dict[str, Approval] = {}
        self.questions: list[dict] = []
        self.assessment = ""
        self.revision = 0
        self._counters: dict[str, int] = {}

    def next_id(self, prefix: str) -> str:
        self._counters[prefix] = self._counters.get(prefix, 0) + 1
        return f"{prefix}{self._counters[prefix]}"

    # ---- references ----------------------------------------------------------------------------

    def add_ref(self, prefix: str, entry: dict) -> str:
        """Register what a tool returned so that findings can cite it. KB refs keep their own id."""
        ref = entry.get("ref") or f"{prefix}-{self._counters.get(prefix, 0) + 1}"
        if "ref" not in entry:
            self._counters[prefix] = self._counters.get(prefix, 0) + 1
        self.refs[ref] = {**entry, "ref": ref}
        return ref

    # ---- tasks ---------------------------------------------------------------------------------

    def ready(self) -> list[Task]:
        """Pending tasks whose dependencies are all done."""
        out = []
        for task in self.tasks.values():
            if task.status != "pending":
                continue
            deps = [self.tasks[d] for d in task.depends_on if d in self.tasks]
            if all(d.status == "done" for d in deps):
                out.append(task)
        return out

    def stuck(self) -> list[Task]:
        """Pending tasks that can never start because something they depend on did not finish."""
        dead = ("failed", "blocked", "cancelled")
        return [t for t in self.tasks.values() if t.status == "pending"
                and any(self.tasks[d].status in dead for d in t.depends_on if d in self.tasks)]

    def open_tasks(self) -> list[Task]:
        return [t for t in self.tasks.values() if t.status in OPEN]

    # ---- hypotheses ----------------------------------------------------------------------------

    def leading(self) -> Hypothesis | None:
        live = [h for h in self.hypotheses.values() if h.status != "rejected"]
        return max(live, key=lambda h: h.confidence) if live else None

    def challenge_for(self, hypothesis_id: str) -> dict | None:
        return next((c for c in reversed(self.challenges) if c["hypothesis"] == hypothesis_id), None)

    # ---- the text every agent is shown -----------------------------------------------------------

    def digest(self, health: dict, clock: str) -> str:
        lines = [f"INCIDENT CLOCK {clock}", "", "OBJECTIVE (the page, as written by the human)", self.objective, ""]
        lines.append("WHAT THE HUMAN HAS TOLD US")
        lines += [f"- {c}" for c in self.constraints] or ["- nothing yet"]
        lines.append("")
        bad = {name: row for name, row in health.items() if row["status"] != "ok"}
        lines.append("SYSTEM HEALTH NOW (status page summary; use tools for detail)")
        lines += [f"- {name}: {row['status']} (errors {row['error_rate']}%, p95 {row['latency_p95']} ms, "
                  f"version {row['version']})" for name, row in bad.items()] or ["- every service reads ok"]
        if bad:
            lines.append(f"- all other services read ok ({len(health) - len(bad)} of {len(health)})")
        lines.append("")
        lines.append("THEORIES")
        lines += [f"- {h.id} [{h.status}, confidence {h.confidence:.2f}] {h.statement}"
                  for h in self.hypotheses.values()] or ["- none yet"]
        lines.append("")
        lines.append("PLAN (task id, status, owner, title, depends on, result)")
        for t in self.tasks.values():
            deps = f" after {','.join(t.depends_on)}" if t.depends_on else ""
            tail = f" -> {t.result}" if t.result else (f" -> cancelled: {t.reason}" if t.reason else "")
            if t.status in ("failed", "blocked"):
                tail += " (this task will NOT run again; if its work is still needed, add a new task for it)"
            lines.append(f"- {t.id} [{t.status}] {t.owner}: {t.title}{deps}{tail}")
        if not self.tasks:
            lines.append("- no tasks yet")
        lines.append("")
        lines.append("EVIDENCE (id, who, claim, references)")
        for e in self.evidence:
            flag = "" if e.verified else " [UNVERIFIED: cites references that do not exist]"
            link = f" ({e.stance} {e.hypothesis})" if e.hypothesis and e.stance != "neutral" else ""
            lines.append(f"- {e.id} {e.by}: {e.claim} [{', '.join(e.refs) or 'no reference'}]{link}{flag}")
        if not self.evidence:
            lines.append("- none yet")
        if self.conflicts:
            lines.append("")
            lines.append("CONFLICTING SOURCES")
            lines += [f"- {' vs '.join(c['between'])}: {c['explanation']} Recommended: {c['recommendation']}"
                      for c in self.conflicts]
        if self.challenges:
            lines.append("")
            lines.append("SKEPTIC REVIEWS")
            lines += [f"- {c['hypothesis']}: {c['verdict']}. {c['summary']}" for c in self.challenges]
        if self.approvals:
            lines.append("")
            lines.append("DECISIONS AT THE GATE")
            for a in self.approvals.values():
                target = f"{a.action} {a.service or ''}".strip()
                note = f" Human note: {a.note}" if a.note else ""
                outcome = f" Outcome: {a.outcome}" if a.outcome else ""
                lines.append(f"- {a.id} {target} {a.params or ''}: {a.status}.{note}{outcome}")
        return "\n".join(lines)

    def as_dict(self) -> dict:
        return {"objective": self.objective, "constraints": self.constraints,
                "tasks": [asdict(t) for t in self.tasks.values()],
                "hypotheses": [asdict(h) for h in self.hypotheses.values()],
                "evidence": [asdict(e) for e in self.evidence], "conflicts": self.conflicts,
                "challenges": self.challenges, "approvals": [asdict(a) for a in self.approvals.values()],
                "assessment": self.assessment, "revision": self.revision}
