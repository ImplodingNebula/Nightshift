"""Plan mechanics: dependencies, parallelism, cancellation, revisions, human messages, budgets."""
import asyncio

import pytest

from app.board import Board, Task
from app.tools import T, Ctx
from tests.conftest import seed_review, call, kinds, run_to_end


def plan(*tasks, **extra):
    return call("revise_plan", assessment="a", reason="r", add_tasks=list(tasks), **extra)


def task(key, owner, depends_on=(), title=None):
    return {"key": key, "title": title or key, "owner": owner, "detail": "d", "depends_on": list(depends_on)}


def handoff():
    return call("hand_over", summary="stop", what_is_needed="nothing")


def handoff_when_idle(messages):
    """Commander policy: leave things alone while work is open, hand over once every task has settled."""
    brief = messages[1]["content"]
    if "[running]" in brief or "[pending]" in brief:
        return [call("revise_plan", assessment="waiting", reason="work is still open")]
    return [handoff()]


# ---- Board -------------------------------------------------------------------------------------

def test_ready_releases_a_task_only_when_all_dependencies_are_done():
    board = Board("page")
    a, b = Task("T1", "a", "investigator"), Task("T2", "b", "librarian")
    c = Task("T3", "c", "skeptic", depends_on=["T1", "T2"])
    board.tasks = {t.id: t for t in (a, b, c)}
    assert [t.id for t in board.ready()] == ["T1", "T2"]
    a.status = "done"
    assert [t.id for t in board.ready()] == ["T2"]
    b.status = "running"
    assert board.ready() == []
    b.status = "done"
    assert [t.id for t in board.ready()] == ["T3"]


@pytest.mark.parametrize("dead", ["cancelled", "failed", "blocked"])
def test_stuck_finds_tasks_behind_a_dead_dependency(dead):
    board = Board("page")
    a, b = Task("T1", "a", "investigator", status=dead), Task("T2", "b", "librarian", depends_on=["T1"])
    board.tasks = {t.id: t for t in (a, b)}
    assert [t.id for t in board.stuck()] == ["T2"]


# ---- the loop ----------------------------------------------------------------------------------

async def test_different_owners_run_in_parallel(make_run, script):
    run = make_run()
    script.delays = {"investigator": 0.1, "librarian": 0.1}
    script.default["commander"] = handoff_when_idle
    script.add("commander", [plan(task("a", "investigator"), task("b", "librarian"))])
    await run_to_end(run)
    assert script.max_in_flight == 2
    assert {t.status for t in run.board.tasks.values()} == {"done"}


async def test_two_tasks_of_the_same_owner_never_overlap(make_run, script):
    run = make_run()
    script.delays = {"investigator": 0.05}
    script.default["commander"] = handoff_when_idle
    script.add("commander", [plan(task("a", "investigator"), task("b", "investigator"))])
    await run_to_end(run)
    assert script.max_active["investigator"] == 1
    assert [t.status for t in run.board.tasks.values()] == ["done", "done"]


@pytest.mark.parametrize("status", ["failed", "blocked"])
async def test_task_behind_a_failed_dependency_is_cancelled_by_the_loop(make_run, script, status):
    run = make_run()
    script.default["commander"] = handoff_when_idle
    script.add("commander", [plan(task("a", "investigator"), task("b", "librarian", ["a"]))])
    script.add("investigator", [call("submit_report", status=status, summary="could not")])
    await run_to_end(run)
    assert run.board.tasks["T1"].status == status
    assert run.board.tasks["T2"].status == "cancelled"
    assert "did not finish" in run.board.tasks["T2"].reason
    assert script.seen["librarian"] == []  # it never started
    assert any("T2 was cancelled" in line for line in script.seen["commander"][1][1]["content"].splitlines())


async def test_task_behind_a_cancelled_dependency_is_cancelled_too(make_run, script):
    run = make_run()
    # b waits behind a (same owner), c depends on b. The human speaks while a runs, and the Commander
    # uses that turn to cancel b; the loop must then cancel c.
    script.default["commander"] = handoff_when_idle
    script.add("commander",
               [plan(task("a", "investigator"), task("b", "investigator"), task("c", "librarian", ["b"]))],
               [call("revise_plan", assessment="a", reason="r", cancel_tasks=[{"id": "T2", "reason": "no longer"}])])

    def speak(messages):
        run.say("change of plan")
        return [call("submit_report", status="done", summary="a done")]

    script.add("investigator", speak)
    await run_to_end(run)
    assert run.board.tasks["T1"].status == "done"
    assert run.board.tasks["T2"].status == "cancelled" and run.board.tasks["T2"].reason == "no longer"
    assert run.board.tasks["T3"].status == "cancelled"
    assert "did not finish" in run.board.tasks["T3"].reason
    assert script.seen["librarian"] == []


# ---- revise_plan -------------------------------------------------------------------------------

async def test_revise_plan_that_changes_nothing_does_not_bump_the_revision(make_run):
    run = make_run()
    ctx = Ctx(run=run, agent="commander")
    out = await T["revise_plan"].handler(ctx, {"assessment": "a", "reason": "r"})
    assert run.board.revision == 0 and out.final == {"kind": "plan", "added": 0, "cancelled": 0}
    assert kinds(run) == ["plan.reviewed"]
    # cancelling something that does not exist, or is already finished, changes nothing either
    run.board.tasks["T9"] = Task("T9", "x", "librarian", status="done")
    await T["revise_plan"].handler(ctx, {"assessment": "a", "reason": "r",
                                         "cancel_tasks": [{"id": "T9", "reason": "x"}, {"id": "nope", "reason": "x"}]})
    assert run.board.revision == 0 and kinds(run) == ["plan.reviewed", "plan.reviewed"]


async def test_revise_plan_that_adds_or_cancels_bumps_the_revision(make_run):
    run = make_run()
    ctx = Ctx(run=run, agent="commander")
    await T["revise_plan"].handler(ctx, {"assessment": "a", "reason": "r", "add_tasks": [task("a", "investigator")]})
    assert run.board.revision == 1 and kinds(run) == ["plan.revised"]
    assert run.board.tasks["T1"].revision == 1
    await T["revise_plan"].handler(ctx, {"assessment": "a", "reason": "r", "cancel_tasks": [{"id": "T1", "reason": "x"}]})
    assert run.board.revision == 2 and kinds(run)[-1] == "plan.revised"
    assert run.board.tasks["T1"].status == "cancelled"


async def test_revise_plan_reports_bad_owner_and_unknown_dependency(make_run):
    run = make_run()
    out = await T["revise_plan"].handler(Ctx(run=run, agent="commander"), {
        "assessment": "a", "reason": "r",
        "add_tasks": [task("a", "wizard"), task("b", "librarian", ["ghost"])]})
    assert len(out.data["problems"]) == 2
    assert out.data["added"] == ["T1"] and run.board.tasks["T1"].depends_on == []


# ---- 7. the human speaks mid-run ----------------------------------------------------------------

async def test_human_message_reaches_the_next_commander_brief(make_run, script):
    run = make_run()
    text = "do not touch the database tonight"

    def investigator_turn(messages):
        run.say(text)
        return [call("submit_report", status="done", summary="looked")]

    script.add("commander", [plan(task("a", "investigator"))], [handoff()])
    script.add("investigator", investigator_turn)
    await run_to_end(run)
    assert any(text in c for c in run.board.constraints)
    brief = script.seen["commander"][1][1]["content"]
    assert f"NEW INSTRUCTION FROM THE HUMAN: {text}" in brief
    assert text in brief.split("WHAT THE HUMAN HAS TOLD US")[1]
    assert "user.message" in kinds(run)


def test_say_ignores_blank_text(make_run):
    run = make_run()
    run.say("   ")
    assert run.board.constraints == [] and run.changes == []


# ---- 8. budgets --------------------------------------------------------------------------------

async def test_commander_turn_budget_ends_the_run_as_handed_over(make_run):
    run = make_run(limits={"commander_turns": 2})
    await run_to_end(run)
    assert run.outcome == "handed_over" and run.commander_turns == 2
    finished = [e for e in run.events if e["type"] == "run.finished"][0]
    assert "all of its turns" in finished["summary"]


async def test_model_call_budget_ends_the_run_as_handed_over(make_run, script):
    run = make_run(limits={"model_calls": 1})
    script.add("commander", [plan(task("a", "investigator"))])
    await run_to_end(run)
    assert run.outcome == "handed_over" and run.model_calls == 1
    finished = [e for e in run.events if e["type"] == "run.finished"][0]
    assert "budget" in finished["summary"]
    assert script.n == 1


async def test_a_silent_crew_is_handed_over_not_looped_forever(make_run):
    run = make_run()
    await run_to_end(run)
    assert run.outcome == "handed_over" and run.stalls > 2


# ---- plans that could never run are refused, and Operator tasks wait for the Skeptic --------------

def commander(run):
    return Ctx(run=run, agent="commander")


async def replan(run, *tasks, **extra):
    return await T["revise_plan"].handler(commander(run), {"assessment": "a", "reason": "r", "add_tasks": list(tasks), **extra})


async def test_task_depending_on_a_blocked_task_is_not_added_and_the_turn_stays_open(make_run):
    run = make_run()
    await replan(run, {"key": "fix", "title": "Roll back payments-api", "owner": "investigator"})
    run.board.tasks["T1"].status = "blocked"
    out = await replan(run, {"title": "Verify recovery", "owner": "investigator", "depends_on": ["T1"]})
    assert not out.ok and out.final is None
    assert "T1" in out.data["problems"][0] and "blocked" in out.data["problems"][0]
    assert list(run.board.tasks) == ["T1"] and run.board.revision == 1
    # ids are not burned by the refused task
    await replan(run, {"title": "Roll back payments-api again", "owner": "investigator"})
    assert list(run.board.tasks) == ["T1", "T2"]


async def test_a_blocked_task_can_be_redone_under_the_same_title(make_run):
    run = make_run()
    await replan(run, {"title": "Roll back payments-api", "owner": "investigator"})
    run.board.tasks["T1"].status = "blocked"
    out = await replan(run, {"title": "Roll back payments-api", "owner": "investigator"})
    assert out.data["added"] == ["T2"]


async def test_operator_task_waits_for_the_pending_skeptic_review(make_run):
    run = make_run()
    await T["revise_plan"].handler(commander(run), {
        "assessment": "a", "reason": "r",
        "hypotheses": [{"statement": "pool too small", "confidence": 0.8}],
        "add_tasks": [{"title": "Roll back payments-api", "owner": "operator"},
                      {"title": "Challenge the theory", "owner": "skeptic"}]})
    assert run.board.tasks["T1"].depends_on == ["T2"]
    assert [t.id for t in run.board.ready()] == ["T2"]


async def test_operator_task_is_not_held_back_once_the_theory_was_reviewed(make_run):
    run = make_run()
    seed_review(run, "holds")
    await replan(run, {"title": "Roll back payments-api", "owner": "operator"}, )
    assert run.board.tasks["T1"].depends_on == []



# ---- theories and reviews stay attached to each other ---------------------------------------------

async def test_skeptic_task_is_refused_while_no_theory_is_on_the_board(make_run):
    run = make_run()
    out = await replan(run, {"title": "Challenge the theory", "owner": "skeptic"})
    assert not out.ok and out.final is None
    assert "no theory on the board" in out.data["problems"][0]
    assert run.board.tasks == {}


async def test_skeptic_task_is_added_when_the_theory_arrives_in_the_same_call(make_run):
    run = make_run()
    out = await replan(run, {"title": "Challenge the theory", "owner": "skeptic"},
                       hypotheses=[{"statement": "pool too small", "confidence": 0.7}])
    assert out.data["added"] == ["T1"]


async def test_a_theory_restated_without_its_id_is_updated_not_duplicated(make_run):
    run = make_run()
    await replan(run, hypotheses=[{"statement": "The pool is too small", "confidence": 0.5}])
    await replan(run, hypotheses=[{"statement": "the  pool is TOO small", "confidence": 0.9, "status": "confirmed"}])
    assert list(run.board.hypotheses) == ["H1"]
    assert run.board.hypotheses["H1"].confidence == 0.9 and run.board.hypotheses["H1"].status == "confirmed"


async def test_malformed_plan_entries_are_reported_not_raised(make_run):
    run = make_run()
    out = await T["revise_plan"].handler(commander(run), {
        "assessment": "a", "reason": "r", "hypotheses": ["just a string", {"statement": "x", "confidence": "high"}],
        "add_tasks": ["not a task", {"title": "Look at logs", "owner": "investigator"}], "cancel_tasks": ["T9"]})
    assert out.data["added"] == ["T1"]
    assert len([p for p in out.data["problems"] if "ignored" in p]) == 2
    assert run.board.hypotheses["H1"].confidence == 0.3


async def test_problems_from_a_partly_accepted_plan_reach_the_next_brief(make_run):
    run = make_run()
    await replan(run, {"title": "Look at logs", "owner": "investigator"}, {"title": "Nobody's task", "owner": "nobody"})
    assert any("no valid owner" in change for change in run.changes)
