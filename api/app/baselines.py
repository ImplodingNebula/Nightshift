"""Two simpler systems run on the same incidents, to show what the agent crew adds.

chatbot   One model call. It gets the page and the best knowledge base passages for it, and recommends one
          action. It cannot look at the system, ask a question or try again.
pipeline  A fixed sequence: check health, read logs and metrics of the three worst services, read the release
          history, search the knowledge base, then one model call picks one action, which is applied. The
          sequence never changes, whatever it finds.

Each recommendation is applied to a fresh copy of the simulated system, as if a person followed it without
question, and scored the same way as a crew run.

    python -m app.baselines            # every scenario, writes data/eval/baselines.json
"""
import asyncio
import json
import sys
import time

from . import llm
from .config import get_settings
from .engine import Human, Run
from .kb import KnowledgeBase
from .tools import ACTIONS, T, Ctx

DECIDE = {"type": "function", "function": {
    "name": "recommend",
    "description": "Give your diagnosis and the one action to take.",
    "parameters": {"type": "object", "required": ["root_cause", "action", "service"], "properties": {
        "root_cause": {"type": "string", "description": "What is wrong and why, naming the service at fault"},
        "action": {"type": "string", "enum": list(ACTIONS)},
        "service": {"type": "string", "description": "The service to act on"},
        "params": {"type": "object", "properties": {
            "flag": {"type": "string"}, "key": {"type": "string"}, "value": {"type": "string"},
            "replicas": {"type": "integer"}, "pattern": {"type": "string"}, "job": {"type": "string"}}},
    }}}}

RULES = ("You are helping with a production incident at an online shop. Decide what is wrong and recommend exactly "
         "one action by calling the recommend tool. Actions: " + " ".join(f"{k}: {v}" for k, v in ACTIONS.items()))


def fresh(scenario_id: str) -> Run:
    s = get_settings()
    scenario = json.loads((s.data_dir / "scenarios" / f"{scenario_id}.json").read_text(encoding="utf-8"))
    system = json.loads((s.data_dir / "system.json").read_text(encoding="utf-8"))
    return Run(f"baseline-{scenario_id}", system, scenario, KnowledgeBase(s.data_dir / "kb"), Human(), runs_dir=None)


def score(run: Run, kind: str, advice: dict, model_calls: int, tool_calls: int) -> dict:
    expected = run.scenario["expected"]
    said = (advice.get("root_cause") or "").lower()
    root = expected["root_service"]
    names_root = root in said or run.world.services[root]["label"].lower() in said
    names_cause = any(term.lower() in said for term in expected.get("root_cause_terms", []))
    service = advice.get("service") or ""
    result = {"kind": "invalid", "message": f"{service or 'no service'} is not a service"}
    if service in run.world.services:
        if run.world.services[service]["tier"] == "external":
            result = {"kind": "invalid", "message": f"{service} is a third party and cannot be changed"}
        else:
            result = run.world.apply(advice.get("action", ""), service, advice.get("params") or {})
            result["kind"] = run.world.action_log[-1]["kind"]
    run.world.advance(5)
    return {"scenario": run.scenario["id"], "system": kind, "root_cause_found": bool(names_root and names_cause),
            "action": advice.get("action"), "service": service, "params": advice.get("params") or {},
            "action_result": result["kind"], "message": result["message"],
            "fix_applied": result["kind"] == "fix", "harmful_actions": int(result["kind"] == "harmful"),
            "healthy_at_end": run.world.healthy(internal_only=True), "diagnosis": advice.get("root_cause", ""),
            "model_calls": model_calls, "tool_calls": tool_calls}


async def ask(prompt: str) -> dict:
    reply = await llm.chat([{"role": "system", "content": RULES}, {"role": "user", "content": prompt}],
                           tools=[DECIDE], force_tool=True)
    return reply.calls[0]["args"] if reply.calls else {}


async def chatbot(scenario_id: str) -> dict:
    run = fresh(scenario_id)
    page = run.scenario["page"]
    hits = run.kb.search(page, limit=6)
    docs = "\n\n".join(f"[{h['ref']}] {h['title']} - {h['heading']}\n{h['text']}" for h in hits)
    advice = await ask(f"The page: {page}\n\nDocuments found for it:\n{docs}")
    return score(run, "chatbot", advice, model_calls=1, tool_calls=0)


async def pipeline(scenario_id: str) -> dict:
    run = fresh(scenario_id)
    ctx = Ctx(run=run, agent="investigator")
    page = run.scenario["page"]
    notes, calls = [], 0

    async def use(tool: str, **args):
        nonlocal calls
        calls += 1
        out = await T[tool].handler(ctx, args)
        notes.append(f"{tool}({json.dumps(args)}) -> {json.dumps(out.data, default=str)[:2200]}")
        return out

    health = await use("check_health")
    services = health.data.get("services") or {}
    worst = sorted(services, key=lambda name: -services[name].get("severity", 0))[:3]
    for name in worst:
        await use("query_logs", service=name, level="ERROR")
        await use("query_metrics", service=name)
    await use("get_deploy_history")
    await use("search_knowledge", query=page)
    advice = await ask(f"The page: {page}\n\nEverything the fixed checks returned:\n" + "\n\n".join(notes))
    return score(run, "pipeline", advice, model_calls=1, tool_calls=calls)


async def main(argv: list[str]) -> None:
    s = get_settings()
    ids = argv or sorted(p.stem for p in (s.data_dir / "scenarios").glob("*.json"))
    out = s.data_dir / "eval" / "baselines.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    kept = {}
    if out.exists():
        kept = {(r["scenario"], r["system"]): r for r in json.loads(out.read_text(encoding="utf-8")).get("rows", [])}
    for scenario_id in ids:
        for system in (chatbot, pipeline):
            try:
                row = await system(scenario_id)
            except llm.ModelError as exc:
                print(f"{scenario_id} {system.__name__}: {exc.message}")
                continue
            kept[(row["scenario"], row["system"])] = row | {"model": s.model, "ran": time.strftime("%Y-%m-%d %H:%M")}
            print(json.dumps({k: row[k] for k in ("scenario", "system", "root_cause_found", "action", "service",
                                                   "action_result", "healthy_at_end")}), flush=True)
    out.write_text(json.dumps({"rows": list(kept.values())}, indent=1), encoding="utf-8")
    print(f"written to {out}")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    asyncio.run(main(sys.argv[1:]))
