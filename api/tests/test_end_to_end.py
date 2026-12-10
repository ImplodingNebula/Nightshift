"""One whole scripted run of pool-exhaustion, from the page to a filed write-up."""
import json

from tests.conftest import ScriptedHuman, call, last_tool_json, run_to_end

REPORT_REFS = ["LOG-1", "MET-1", "DEP-1"]
WRITEUP = "## Summary\n" + ("payments-api lost its connection pool after release 2.14.0 and was rolled back. " * 4)


def commander_policy(messages):
    brief = messages[1]["content"]
    if "T5 [done]" in brief:
        return [call("declare_resolved", root_cause="payments-api database connection pool shrank to 8 in 2.14.0",
                     fix="rolled payments-api back to 2.13.4", summary="Checkout recovered after the rollback.",
                     evidence_refs=["LOG-1"])]
    return [call("revise_plan", assessment="waiting", reason="nothing to change")]


def search_then_report(messages):
    ref = next(r["ref"] for r in last_tool_json(messages)["results"] if r["doc"] == "rb-payments-pool")
    return [call("submit_report", status="done", summary="runbook found", findings=[
        {"claim": "the runbook covers pool exhaustion", "refs": [ref], "hypothesis": "H1", "stance": "supports"}])]


async def test_pool_exhaustion_resolves_end_to_end(make_run, script, tmp_path):
    human = ScriptedHuman(answers=["Started 20 minutes ago; rollbacks are allowed."])
    run = make_run(human=human)
    task = lambda key, owner, deps=(), service="payments-api": {  # noqa: E731
        "key": key, "title": f"{owner} {key}", "owner": owner, "detail": "d", "depends_on": list(deps),
        "service": service}
    script.default["commander"] = commander_policy
    script.add("commander",
               [call("ask_user", question="When did it start?", why="scopes the search", options=["now", "20 min"])],
               [call("revise_plan", assessment="payments looks broken", reason="first plan",
                     hypotheses=[{"statement": "payments-api pool exhausted after 2.14.0", "confidence": 0.7,
                                  "service": "payments-api"}],
                     add_tasks=[task("inv", "investigator"), task("lib", "librarian", service=None),
                                task("skep", "skeptic", ["inv", "lib"]),
                                task("op", "operator", ["skep"]),
                                task("verify", "investigator", ["op"])])])
    script.add("investigator",
               [call("query_logs", service="payments-api", level="ERROR"),
                call("query_metrics", service="payments-api"),
                call("get_deploy_history", service="payments-api")],
               [call("submit_report", status="done", summary="pool is exhausted after 2.14.0", findings=[
                   {"claim": "pool timeouts in payments-api", "refs": REPORT_REFS[:2], "hypothesis": "H1",
                    "stance": "supports"},
                   {"claim": "2.14.0 shrank the pool", "refs": ["DEP-1"], "hypothesis": "H1", "stance": "supports"}])],
               [call("check_health", service="payments-api")],
               [call("submit_report", status="done", summary="payments-api healthy again", findings=[
                   {"claim": "payments-api reads ok", "refs": ["HLT-1"], "hypothesis": "H1", "stance": "supports"}])])
    script.add("librarian",
               [call("search_knowledge", query="connection pool exhausted")],
               search_then_report,
               [call("file_writeup", title="Checkout failures after payments 2.14.0", markdown=WRITEUP)],
               [call("submit_report", status="done", summary="filed")])
    script.add("skeptic",
               [call("query_logs", service="payments-api", level="ERROR")],
               [call("submit_challenge", hypothesis="H1", verdict="holds", summary="could not break it")])
    script.add("operator",
               [call("check_health", service="payments-api")],
               [call("propose_action", action="rollback", service="payments-api", rationale="2.14.0 shrank the pool",
                     risk="brief restart", rollback_plan="roll forward", evidence_refs=["LOG-1"])],
               [call("submit_report", status="done", summary="rolled back")])

    await run_to_end(run)

    assert run.outcome == "resolved", [e for e in run.events if e["type"] == "run.finished"]
    types = {e["type"] for e in run.events}
    for needed in ("run.started", "plan.revised", "evidence.added", "approval.requested", "approval.resolved",
                   "action.executed", "incident.resolved", "writeup.filed", "run.finished"):
        assert needed in types, needed
    assert run.events[0]["type"] == "run.started" and run.events[-1]["type"] == "run.finished"

    assert len(human.questions) == 1 and len(human.approvals) == 1
    assert run.world.services["payments-api"]["version"] == "2.13.4"
    assert run.false_resolutions == 0 and run.gate_refusals == 0
    assert run.world.healthy(internal_only=True)
    assert all(e.verified for e in run.board.evidence)

    debrief = run.debrief()
    assert debrief["root_cause_found"] is True
    assert debrief["fix_applied"] and debrief["harmful_actions"] == 0
    assert debrief["approvals"]["approved"] == 1
    assert "rb-payments-pool" in debrief["documents_cited"]

    assert run.writeup and run.kb.read("pm-t1")
    trace = tmp_path / "t1.json"
    assert trace.is_file()
    saved = json.loads(trace.read_text(encoding="utf-8"))
    assert saved["meta"]["outcome"] == "resolved" and len(saved["events"]) == len(run.events)
