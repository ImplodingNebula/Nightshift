"""Evaluation harness: run scenarios with a scripted human and score them against the known answer.

    python -m app.evalh                      every scenario, written to data/eval/latest.json
    python -m app.evalh pool-exhaustion -v   one scenario, printing the trace as it happens

The scripted human answers questions only from the scenario's `user_facts`, approves by default, and
follows the per-scenario script below (reject this, say that mid-run), so that changing requirements
and rejected proposals are exercised the same way every time.
"""
import argparse
import asyncio
import json
import re
import sys
import time

from . import llm
from .config import get_settings
from .engine import Human, Run
from .kb import KnowledgeBase

# What the human does beyond approving. `say` fires once, after the named event type has been seen
# `after` times.
SCRIPTS = {
    "no-rollback": {"reject": [{"action": "rollback", "note": "No rollbacks tonight. Finance is in month-end close and that release touched the orders schema."}],
                    "say": [{"on": "evidence.added", "after": 2, "text": "Change from my side: finance is in month-end close, so no rollbacks tonight whatever we find."}]},
    "cache-conflict": {"reject": [{"action": "restart", "service": "session-cache", "note": "I am not restarting the shared cache on the word of one old runbook. Check what happened last time."}]},
    "provider-outage": {"say": [{"on": "evidence.added", "after": 3, "text": "Support is asking what to tell customers. Get a status update drafted for my approval."}]},
    "pool-exhaustion": {"say": [{"on": "evidence.added", "after": 2, "text": "Update from support: failures are only on card payments. Do not spend time on search or catalog."}]},
}


def words(text: str) -> set[str]:
    return {w for w in re.findall(r"[a-z]+", text.lower()) if len(w) > 3}


class ScriptedHuman(Human):
    def __init__(self, scenario: dict):
        self.facts = scenario.get("user_facts", [])
        self.script = SCRIPTS.get(scenario["id"], {})
        self.log: list[dict] = []

    async def answer(self, run, question):
        asked = words(question["question"] + " " + question.get("why", ""))
        ranked = sorted(self.facts, key=lambda fact: -len(words(fact) & asked))
        hits = [fact for fact in ranked if words(fact) & asked][:2]
        reply = " ".join(hits) if hits else "I do not know."
        self.log.append({"question": question["question"], "answer": reply})
        return reply

    async def decide(self, run, approval):
        for rule in self.script.get("reject", []):
            if rule.get("action") in (approval.action, None) and rule.get("service") in (approval.service, None):
                self.log.append({"proposal": f"{approval.action} {approval.service}", "decision": "rejected"})
                return {"decision": "rejected", "note": rule["note"]}
        self.log.append({"proposal": f"{approval.action} {approval.service or ''}".strip(), "decision": "approved"})
        return {"decision": "approved", "note": ""}


def line(event: dict) -> str | None:
    """One readable line per interesting event, for traces in the terminal and the report."""
    kind, who = event["type"], event.get("agent", "")
    head = f"{event['clock'][:5]} "
    if kind == "plan.revised":
        added = "; ".join(f"{t['id']} {t['owner']}: {t['title']}" for t in event["added"])
        cut = f" | cancelled {', '.join(event['cancelled'])}" if event["cancelled"] else ""
        return f"{head}PLAN v{event['revision']} ({event['reason']}) + {added or 'nothing'}{cut}"
    if kind == "tool.call" and event["tool"] not in ("revise_plan", "submit_report"):
        return f"{head}  {who} -> {event['tool']}({json.dumps(event['args'], default=str)[:150]})"
    if kind == "tool.result" and event["tool"] not in ("revise_plan", "submit_report"):
        return f"{head}  {who} <- {'ok' if event['ok'] else 'FAILED'} {event.get('ref') or ''} {event['summary'][:150]}"
    if kind == "task.updated" and event["task"]["status"] in ("done", "failed", "blocked", "cancelled"):
        t = event["task"]
        return f"{head}TASK {t['id']} {t['status'].upper()} ({t['owner']}): {(t['result'] or t['reason'])[:170]}"
    if kind == "evidence.added":
        e = event["evidence"]
        return f"{head}  EVIDENCE {e['id']}{'' if e['verified'] else ' [UNVERIFIED]'}: {e['claim'][:150]} {e['refs']}"
    if kind == "hypothesis.updated":
        h = event["hypothesis"]
        return f"{head}  THEORY {h['id']} [{h['status']} {h['confidence']:.2f}] {h['statement'][:150]}"
    if kind == "conflict.added":
        return f"{head}  CONFLICT {event['conflict']['between']}: {event['conflict']['recommendation'][:150]}"
    if kind == "challenge.added":
        return f"{head}  SKEPTIC {event['challenge']['verdict']}: {event['challenge']['summary'][:150]}"
    if kind == "question.asked":
        return f"{head}QUESTION: {event['question']['question']}"
    if kind == "question.answered":
        return f"{head}ANSWER: {event['answer']}"
    if kind == "approval.requested":
        a = event["approval"]
        return f"{head}GATE {a['id']}: {a['action']} {a['service'] or ''} {a['params']} - {a['rationale'][:140]}"
    if kind == "approval.resolved":
        return f"{head}GATE {event['id']} {event['decision'].upper()} {event['note']}"
    if kind == "action.executed":
        return f"{head}ACTION {event['action']} {event['service']}: {event['message']}"
    if kind == "user.message":
        return f"{head}HUMAN: {event['text']}"
    if kind in ("incident.resolved", "run.finished"):
        return f"{head}{kind.upper()}: {event.get('summary', '')[:200]} {event.get('outcome', '')}"
    return None


async def run_scenario(scenario_id: str, verbose: bool = False, save: bool = True) -> dict:
    s = get_settings()
    data = s.data_dir
    scenario = json.loads((data / "scenarios" / f"{scenario_id}.json").read_text(encoding="utf-8"))
    system = json.loads((data / "system.json").read_text(encoding="utf-8"))
    human = ScriptedHuman(scenario)
    run = Run(f"eval-{scenario_id}-{time.strftime('%m%d%H%M%S')}", system, scenario, KnowledgeBase(data / "kb"),
              human, runs_dir=(data / "runs") if save else None)
    pending = [dict(item, seen=0) for item in human.script.get("say", [])]

    async def watch():
        async for event in run.stream():
            if event is None:
                continue
            if verbose and (text := line(event)):
                print(text, flush=True)
            for item in pending:
                if event["type"] == item["on"]:
                    item["seen"] += 1
                    if item["seen"] == item["after"]:
                        run.say(item["text"])

    watcher = asyncio.create_task(watch())
    run.main = asyncio.create_task(run.execute())
    await asyncio.gather(run.main, return_exceptions=True)
    await asyncio.wait_for(watcher, timeout=5)
    return {"scenario": scenario_id, "title": scenario["title"], "demonstrates": scenario["demonstrates"],
            "run": run.id, "human": human.log, **run.debrief()}


async def main(argv: list[str]) -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("scenarios", nargs="*")
    parser.add_argument("-v", "--verbose", action="store_true")
    args = parser.parse_args(argv)
    s = get_settings()
    ids = args.scenarios or sorted(p.stem for p in (s.data_dir / "scenarios").glob("*.json"))
    rows = []
    for scenario_id in ids:
        print(f"\n=== {scenario_id} ===", flush=True)
        row = await run_scenario(scenario_id, args.verbose)
        rows.append(row)
        print(json.dumps({k: row[k] for k in ("outcome", "root_cause_found", "fix_applied", "harmful_actions",
                                               "plan_revisions", "tool_calls", "model_calls", "wall_seconds")}))
    # Results are merged by scenario, so scenarios can be run one at a time (free model tiers have daily limits).
    out = s.data_dir / "eval" / "latest.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    kept = {}
    if out.exists():
        kept = {row["scenario"]: row for row in json.loads(out.read_text(encoding="utf-8")).get("rows", [])}
    for row in rows:
        if row["outcome"] != "error" or row["scenario"] not in kept:
            kept[row["scenario"]] = row | {"model": s.model, "ran": time.strftime("%Y-%m-%d %H:%M")}
    out.write_text(json.dumps({"rows": list(kept.values())}, indent=1), encoding="utf-8")
    print(f"\nwritten to {out}")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    asyncio.run(main(sys.argv[1:]))
