"""Shared test helpers: a scripted stand-in for the model, a scripted human, and run builders."""
import asyncio
import json
from collections import Counter, defaultdict, deque
from pathlib import Path

import pytest

from app import llm
from app.board import Approval, Hypothesis
from app.engine import Human, Run
from app.kb import KnowledgeBase

DATA = Path(__file__).resolve().parents[2] / "data"
SYSTEM = json.loads((DATA / "system.json").read_text(encoding="utf-8"))

AGENT_MARKERS = {"commander": "You are the Commander.", "investigator": "You are the Investigator.",
                 "librarian": "You are the Librarian.", "operator": "You are the Operator.",
                 "skeptic": "You are the Skeptic."}


def scenario(name: str) -> dict:
    return json.loads((DATA / "scenarios" / f"{name}.json").read_text(encoding="utf-8"))


def call(name: str, **args) -> dict:
    return {"name": name, "args": args}


def last_tool_json(messages: list) -> dict:
    """The JSON the most recent tool result carried (what the model was last told)."""
    for message in reversed(messages):
        if message.get("role") == "tool":
            return json.loads(message["content"])
    raise AssertionError("no tool result in the conversation yet")


def terminating(agent: str) -> list:
    """The call that ends an agent's turn, used when its script has run out."""
    return {
        "commander": [call("revise_plan", assessment="nothing new", reason="nothing to change")],
        "investigator": [call("submit_report", status="done", summary="done")],
        "librarian": [call("submit_report", status="done", summary="done")],
        "operator": [call("submit_report", status="done", summary="done")],
        "skeptic": [call("submit_challenge", hypothesis="H1", verdict="holds", summary="holds")],
    }[agent]


class Script:
    """A fake model. Each model call pops the asking agent's next entry from its queue.

    An entry is a list of `call(...)` dicts, or a function(messages) -> list of calls. When an agent's queue
    is empty, `default[agent]` (a function of the messages) or the agent's terminating call is used, so a
    test never hangs.
    """

    def __init__(self):
        self.queues: dict[str, deque] = defaultdict(deque)
        self.default: dict = {}
        self.delays: dict[str, float] = {}
        self.seen: dict[str, list] = defaultdict(list)  # agent -> the messages of each of its model calls
        self.active = Counter()
        self.max_active = Counter()
        self.in_flight = 0
        self.max_in_flight = 0  # most non-Commander agents waiting on the model at once
        self.n = 0

    def add(self, agent: str, *entries) -> "Script":
        self.queues[agent].extend(entries)
        return self

    @staticmethod
    def who(messages: list) -> str:
        system = messages[0]["content"]
        for agent, marker in AGENT_MARKERS.items():
            if marker in system:
                return agent
        raise AssertionError("cannot tell which agent is asking")

    async def __call__(self, messages, tools, force_tool):
        agent = self.who(messages)
        self.seen[agent].append(list(messages))
        self.n += 1
        queue = self.queues[agent]
        if queue:
            entry = queue.popleft()
        else:
            entry = self.default.get(agent) or terminating(agent)
        calls = entry(messages) if callable(entry) else entry
        delay = self.delays.get(agent, 0)
        if delay and agent != "commander":
            self.active[agent] += 1
            self.max_active[agent] = max(self.max_active[agent], self.active[agent])
            self.in_flight += 1
            self.max_in_flight = max(self.max_in_flight, self.in_flight)
            try:
                await asyncio.sleep(delay)
            finally:
                self.active[agent] -= 1
                self.in_flight -= 1
        out, wire = [], []
        for c in calls:
            cid = f"call_{self.n}_{len(out)}"
            out.append({"id": cid, "name": c["name"], "args": c["args"]})
            wire.append({"id": cid, "type": "function",
                         "function": {"name": c["name"], "arguments": json.dumps(c["args"])}})
        return llm.Reply(message={"role": "assistant", "content": "", "tool_calls": wire}, calls=out,
                         model="scripted")


class ScriptedHuman(Human):
    """Answers questions and decides at the gate from lists; approves when the list runs out."""

    def __init__(self, answers=None, decisions=None):
        self.answers = deque(answers or [])
        self.decisions = deque(decisions or [])
        self.questions: list[dict] = []
        self.approvals: list[Approval] = []
        self.withdrawn: list[str] = []

    async def answer(self, run, question):
        self.questions.append(question)
        return self.answers.popleft() if self.answers else "no idea"

    async def decide(self, run, approval):
        self.approvals.append(approval)
        return dict(self.decisions.popleft()) if self.decisions else {"decision": "approved"}

    def withdraw(self, item_id):
        self.withdrawn.append(item_id)


@pytest.fixture(autouse=True)
def script():
    """Installs the fake model for every test (so nothing can reach the network) and always removes it."""
    fake = Script()
    llm.set_backend(fake)
    yield fake
    llm.set_backend(None)


@pytest.fixture
def make_run(tmp_path):
    def build(scenario_name="pool-exhaustion", human=None, limits=None, run_id="t1"):
        return Run(run_id, SYSTEM, scenario(scenario_name), KnowledgeBase(DATA / "kb"), human or ScriptedHuman(),
                   runs_dir=tmp_path, limits=limits)
    return build


def seed_review(run: Run, verdict: str | None) -> None:
    """Put a leading theory on the board and, if verdict is given, a Skeptic review of it."""
    run.board.hypotheses["H1"] = Hypothesis(id="H1", statement="payments-api pool too small", confidence=0.8)
    if verdict:
        run.board.challenges.append({"hypothesis": "H1", "verdict": verdict, "summary": "", "reasons": [],
                                     "missing_checks": [], "task": "T0"})


def propose(action="rollback", service="payments-api", **extra) -> dict:
    return {"action": action, "service": service, "rationale": "because", "risk": "low",
            "rollback_plan": "undo", **extra}


async def run_to_end(run: Run, timeout: float = 10) -> None:
    await asyncio.wait_for(run.execute(), timeout=timeout)


def kinds(run: Run) -> list[str]:
    return [e["type"] for e in run.events]
