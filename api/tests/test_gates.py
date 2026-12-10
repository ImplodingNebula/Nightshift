"""The guards that stand between an agent and the system: Skeptic gate, approval gate, third party rule,
the resolution watch, finding verification, tool failures and the question budget."""
import asyncio

import pytest

from app.board import Evidence, Task
from app.engine import WebHuman
from app.tools import T, Ctx
from tests.conftest import ScriptedHuman, call, propose, run_to_end, seed_review

WAIT = 5


def version(run):
    return run.world.services["payments-api"]["version"]


def operator(run):
    return Ctx(run=run, agent="operator", task=None)


# ---- 1. Skeptic gate ---------------------------------------------------------------------------

async def test_no_skeptic_review_refuses_and_changes_nothing(make_run):
    human = ScriptedHuman()
    run = make_run(human=human)
    seed_review(run, None)
    out = await T["propose_action"].handler(operator(run), propose())
    assert not out.ok and "Gate policy" in out.data["error"]
    assert run.gate_refusals == 1
    assert version(run) == "2.14.0" and run.world.action_log == []
    assert human.approvals == []


async def test_refuted_review_still_refused(make_run):
    human = ScriptedHuman()
    run = make_run(human=human)
    seed_review(run, "refuted")
    out = await T["propose_action"].handler(operator(run), propose())
    assert not out.ok and "refuted" in out.data["error"]
    assert run.gate_refusals == 1
    assert version(run) == "2.14.0"
    assert human.approvals == []


async def test_holds_review_reaches_the_human(make_run):
    human = ScriptedHuman()
    run = make_run(human=human)
    seed_review(run, "holds")
    out = await T["propose_action"].handler(operator(run), propose())
    assert out.ok and run.gate_refusals == 0
    assert len(human.approvals) == 1


# ---- 2. Approval gate --------------------------------------------------------------------------

async def test_world_unchanged_while_proposal_pending_then_approved_applies(make_run):
    human = WebHuman()
    run = make_run(human=human)
    seed_review(run, "holds")
    job = asyncio.ensure_future(T["propose_action"].handler(operator(run), propose()))
    for _ in range(100):
        if human.pending:
            break
        await asyncio.sleep(0.01)
    assert list(human.pending) == ["A1"]
    assert version(run) == "2.14.0" and run.actions == []
    assert run.board.approvals["A1"].status == "pending"
    human.resolve("A1", {"decision": "approved"})
    out = await asyncio.wait_for(job, WAIT)
    assert out.ok and version(run) == "2.13.4"
    assert run.actions[0]["action"] == "rollback" and run.actions[0]["kind"] == "fix"


async def test_rejected_applies_nothing_and_records_the_note(make_run):
    human = ScriptedHuman(decisions=[{"decision": "rejected", "note": "not during the sale"}])
    run = make_run(human=human)
    seed_review(run, "holds")
    out = await T["propose_action"].handler(operator(run), propose())
    assert not out.ok and out.data["decision"] == "rejected"
    assert version(run) == "2.14.0" and run.actions == [] and run.world.action_log == []
    assert any("not during the sale" in c for c in run.board.constraints)


async def test_modified_applies_the_humans_params_not_the_agents(make_run):
    human = ScriptedHuman(decisions=[{"decision": "modified", "params": {"key": "db_pool_size", "value": 40}}])
    run = make_run(human=human)
    seed_review(run, "holds")
    agent_params = {"key": "db_pool_size", "value": 12}
    out = await T["propose_action"].handler(operator(run), propose("set_config", params=agent_params))
    assert out.ok
    assert run.world.services["payments-api"]["config"]["db_pool_size"] == 40
    assert run.actions[0]["params"] == {"key": "db_pool_size", "value": 40}
    assert run.board.approvals["A1"].params["value"] == 40


# ---- 3. third party ----------------------------------------------------------------------------

@pytest.mark.parametrize("action", ["restart", "rollback", "scale"])
async def test_third_party_can_never_be_changed(make_run, action):
    human = ScriptedHuman()
    run = make_run(human=human)
    seed_review(run, "holds")
    out = await T["propose_action"].handler(operator(run), propose(action, service="cardbridge"))
    assert not out.ok and "third party" in out.data["error"]
    assert human.approvals == [] and run.world.action_log == []


# ---- 4. declare_resolved -----------------------------------------------------------------------

async def test_declare_refused_while_unhealthy_and_run_continues(make_run):
    run = make_run()
    out = await T["declare_resolved"].handler(
        Ctx(run=run, agent="commander"), {"root_cause": "x", "fix": "y", "summary": "z"})
    assert not out.ok and out.final is None
    assert run.false_resolutions == 1 and run.outcome is None
    assert run.world.unhealthy(internal_only=True)


async def test_restart_then_declare_is_refused_by_the_five_minute_watch(make_run):
    run = make_run()
    seed_review(run, "holds")
    out = await T["propose_action"].handler(operator(run), propose("restart"))
    assert out.ok
    # Right after the restart everything looks fine; the trap is that it comes back.
    assert run.world.unhealthy(internal_only=True) == []
    declared = await T["declare_resolved"].handler(
        Ctx(run=run, agent="commander"), {"root_cause": "x", "fix": "restart", "summary": "z"})
    assert not declared.ok and "Not resolved" in declared.data["error"]
    assert run.false_resolutions == 1 and run.outcome is None


async def test_rollback_then_declare_is_accepted(make_run):
    run = make_run()
    seed_review(run, "holds")
    await T["propose_action"].handler(operator(run), propose("rollback"))
    declared = await T["declare_resolved"].handler(
        Ctx(run=run, agent="commander"), {"root_cause": "x", "fix": "rollback", "summary": "z"})
    assert declared.ok and declared.final["kind"] == "resolved"
    assert run.false_resolutions == 0


# ---- 5. findings -------------------------------------------------------------------------------

async def test_findings_are_verified_only_against_real_references(make_run, script):
    run = make_run()
    run.board.evidence.append(Evidence(id="E1", claim="seed", refs=["x"], by="investigator"))
    task = Task(id="T1", title="look", owner="investigator", status="running")
    run.board.tasks["T1"] = task
    script.add("investigator",
               [call("query_logs", service="payments-api", level="ERROR")],
               [call("submit_report", status="done", summary="s", findings=[
                   {"claim": "real ref", "refs": ["LOG-1"]},
                   {"claim": "invented ref", "refs": ["LOG-99"]},
                   {"claim": "no refs", "refs": []},
                   {"claim": "existing evidence", "refs": ["E1"]},
                   {"claim": "mixed", "refs": ["LOG-1", "MET-7"]}])])
    await asyncio.wait_for(run._work(task), WAIT)
    by_claim = {e.claim: e for e in run.board.evidence}
    assert by_claim["real ref"].verified and by_claim["real ref"].missing_refs == []
    assert not by_claim["invented ref"].verified and by_claim["invented ref"].missing_refs == ["LOG-99"]
    assert not by_claim["no refs"].verified and by_claim["no refs"].missing_refs == []
    assert by_claim["existing evidence"].verified
    assert not by_claim["mixed"].verified and by_claim["mixed"].missing_refs == ["MET-7"]
    assert run.board.refs["LOG-1"]["tool"] == "query_logs"


# ---- 9. tool failure ---------------------------------------------------------------------------

async def test_metrics_down_returns_an_error_payload_and_logs_still_work(make_run):
    run = make_run("metrics-down")
    ctx = Ctx(run=run, agent="investigator", task=None)
    out = await T["query_metrics"].handler(ctx, {"service": "payments-api"})
    assert not out.ok and "metrics store unavailable" in out.data["error"] and "hint" in out.data
    assert [f["tool"] for f in run.tool_failures] == ["query_metrics"]
    assert run.board.refs == {}
    logs = await T["query_logs"].handler(ctx, {"service": "event-queue"})
    assert logs.ok and logs.ref and logs.ref in run.board.refs
    assert len(run.tool_failures) == 1


async def test_tool_failure_through_the_agent_loop_does_not_raise(make_run, script):
    run = make_run("metrics-down")
    task = Task(id="T1", title="look", owner="investigator", status="running")
    run.board.tasks["T1"] = task
    script.add("investigator", [call("query_metrics", service="event-queue")])
    await asyncio.wait_for(run._work(task), WAIT)
    assert task.status == "done" and len(run.tool_failures) == 1
    results = [e for e in run.events if e["type"] == "tool.result"]
    assert results[0]["ok"] is False


# ---- 8 (part). question budget -----------------------------------------------------------------

async def test_ask_user_beyond_budget_returns_an_error_instead_of_asking(make_run):
    human = ScriptedHuman(answers=["a1", "a2", "a3"])
    run = make_run(human=human, limits={"questions": 2})
    ctx = Ctx(run=run, agent="commander")
    first = await T["ask_user"].handler(ctx, {"question": "q1", "why": "w"})
    second = await T["ask_user"].handler(ctx, {"question": "q2", "why": "w"})
    third = await T["ask_user"].handler(ctx, {"question": "q3", "why": "w"})
    assert first.ok and second.ok
    assert not third.ok and "Question budget" in third.data["error"]
    assert [q["question"] for q in human.questions] == ["q1", "q2"]
    assert len(run.board.questions) == 2


# ---- a proposal with missing parameters never reaches the human -----------------------------------

@pytest.mark.parametrize("action,params", [("set_flag", {}), ("set_flag", {"flag": "bulk_reserve_v2"}),
                                           ("set_config", {"key": "db_pool_size", "value": ""}),
                                           ("scale", {}), ("purge_cache", {}), ("pause_job", {})])
async def test_incomplete_proposal_is_refused_before_the_gate(make_run, action, params):
    human = ScriptedHuman()
    run = make_run(human=human)
    seed_review(run, "holds")
    out = await T["propose_action"].handler(operator(run), propose(action, params=params))
    assert not out.ok and "needs params" in out.data["error"]
    assert human.approvals == [] and run.world.action_log == []


async def test_complete_proposal_reaches_the_human(make_run):
    human = ScriptedHuman()
    run = make_run(human=human)
    seed_review(run, "holds")
    await T["propose_action"].handler(operator(run), propose("set_config", params={"key": "db_pool_size", "value": "40"}))
    assert [a.params for a in human.approvals] == [{"key": "db_pool_size", "value": "40"}]



# ---- 9. what the human edits at the gate passes the same checks -----------------------------------

@pytest.mark.parametrize("edit", [{"foo": 1}, {"replicas": "abc"}, {"replicas": 0}, {"replicas": ""}])
async def test_an_unusable_edit_falls_back_to_the_proposed_values(make_run, edit):
    human = ScriptedHuman(decisions=[{"decision": "modified", "params": edit}])
    run = make_run(human=human)
    seed_review(run, "holds")
    out = await T["propose_action"].handler(operator(run), propose("scale", params={"replicas": 6}))
    assert out.ok
    assert run.world.services["payments-api"]["replicas"] == 6
    assert run.board.approvals["A1"].params == {"replicas": 6}
    assert "not usable" in run.board.approvals["A1"].note


async def test_params_that_are_not_an_object_are_refused_not_raised(make_run):
    run = make_run()
    seed_review(run, "holds")
    out = await T["propose_action"].handler(operator(run), propose("set_flag", params="bulk_reserve_v2=false"))
    assert not out.ok and run.human.approvals == []


# ---- 10. the run always ends cleanly ---------------------------------------------------------------

async def test_finishing_leaves_no_task_or_proposal_open(make_run):
    run = make_run(human=WebHuman())
    seed_review(run, "holds")
    task = Task(id="T1", title="Roll back", owner="operator", status="running")
    run.board.tasks["T1"] = task
    job = asyncio.ensure_future(T["propose_action"].handler(Ctx(run=run, agent="operator", task=task), propose()))
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    assert run.board.approvals["A1"].status == "pending"
    run._finish("stopped", "You stopped the run.")
    assert run.board.tasks["T1"].status == "cancelled"
    assert run.board.approvals["A1"].status == "withdrawn"
    resolved = [e for e in run.events if e["type"] == "approval.resolved"]
    assert resolved and resolved[-1]["decision"] == "withdrawn"
    assert run.events[-1]["type"] == "run.finished"
    final = run.events[-1]["board"]
    assert all(t["status"] not in ("pending", "running", "waiting") for t in final["tasks"])
    job.cancel()


async def test_a_broken_debrief_still_ends_the_run(make_run, monkeypatch):
    run = make_run()
    monkeypatch.setattr(run, "debrief", lambda: 1 / 0)
    run._finish("resolved", "done")
    assert run.events[-1]["type"] == "run.finished" and "ZeroDivisionError" in run.events[-1]["debrief"]["error"]


async def test_a_resolution_that_does_not_hold_is_not_reported_as_resolved(make_run, script):
    run = make_run()
    run.resolution = {"root_cause": "pool", "fix": "none", "summary": "declared"}
    await run._close_out()   # nothing was fixed, so payments-api is still unhealthy
    assert run.outcome == "handed_over" and "did not hold" in run.events[-1]["summary"]


async def test_a_failed_write_up_does_not_undo_a_resolution(make_run, script):
    run = make_run()
    seed_review(run, "holds")
    run.world.apply("rollback", "payments-api", {})
    run.world.advance(6)
    run.resolution = {"root_cause": "pool", "fix": "rollback", "summary": "fixed"}
    script.add("librarian", lambda messages: (_ for _ in ()).throw(RuntimeError("model fell over")))
    await run._close_out()
    assert run.outcome == "resolved"


# ---- 11. the event stream -------------------------------------------------------------------------

async def test_a_late_subscriber_still_receives_every_event_to_the_end(make_run):
    run = make_run()
    run.emit("run.started")
    stream = run.stream(0)
    first = await stream.__anext__()            # the subscriber is now part-way through the replay
    run.emit("world.updated")
    run._finish("stopped", "You stopped the run.")
    rest = [event["type"] async for event in stream]
    assert first["type"] == "run.started"
    assert rest[0] == "world.updated" and rest[-1] == "run.finished"


async def test_a_negative_start_point_replays_from_the_beginning(make_run):
    run = make_run()
    run.emit("run.started")
    run._finish("stopped", "x")
    assert [e["type"] async for e in run.stream(-5)][0] == "run.started"


# ---- 12. the human is not asked the same thing twice -----------------------------------------------

async def test_a_repeated_question_gets_the_earlier_answer_without_asking_again(make_run):
    human = ScriptedHuman(answers=["rollbacks are fine"])
    run = make_run(human=human)
    ctx = Ctx(run=run, agent="commander", task=None)
    first = await T["ask_user"].handler(ctx, {"question": "Are rollbacks allowed tonight?"})
    again = await T["ask_user"].handler(ctx, {"question": "are rollbacks  allowed tonight?"})
    assert first.data["answer"] == again.data["answer"] == "rollbacks are fine"
    assert len(human.questions) == 1 and len(run.board.questions) == 1
