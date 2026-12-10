"""One incident run: the loop that decides who works next, and everything that happens around it.

There is no fixed sequence of steps. The Commander writes a plan of tasks with dependencies; the loop
starts whatever is ready (up to two agents at once), and every time a task finishes, the human speaks,
or nothing is left to do, the Commander is called again to read the board and change the plan.
"""
import asyncio
import json
import re
import time
from dataclasses import asdict
from pathlib import Path

from . import llm
from .agents.crew import run_agent
from .board import Approval, Board, Evidence, Task
from .kb import KnowledgeBase
from .tools import check_params
from .world.sim import World

LIMITS = {"tasks": 26, "questions": 2, "commander_turns": 18, "model_calls": 120, "parallel": 2}
FATAL = ("no_provider", "bad_key")


class OverBudget(Exception):
    pass


class Human:
    """Whoever answers the crew's questions and decides at the gate. The web app and the evaluation
    harness each provide one."""

    async def answer(self, run: "Run", question: dict) -> str:
        raise NotImplementedError

    async def decide(self, run: "Run", approval: Approval) -> dict:
        raise NotImplementedError

    def withdraw(self, item_id: str) -> None:
        pass


class WebHuman(Human):
    """Waits for the person at the screen. The API resolves the pending item when they respond."""

    def __init__(self):
        self.pending: dict[str, asyncio.Future] = {}

    def _wait(self, item_id: str) -> asyncio.Future:
        future = asyncio.get_running_loop().create_future()
        self.pending[item_id] = future
        return future

    async def answer(self, run, question):
        return await self._wait(question["id"])

    async def decide(self, run, approval):
        return await self._wait(approval.id)

    def resolve(self, item_id: str, value) -> bool:
        future = self.pending.pop(item_id, None)
        if future is None or future.done():
            return False
        future.set_result(value)
        return True

    def withdraw(self, item_id: str) -> None:
        future = self.pending.pop(item_id, None)
        if future and not future.done():
            future.cancel()


class Run:
    def __init__(self, run_id: str, system: dict, scenario: dict, kb: KnowledgeBase, human: Human,
                 page: str | None = None, runs_dir: Path | None = None, limits: dict | None = None):
        self.id = run_id
        self.system, self.scenario, self.kb, self.human = system, scenario, kb, human
        self.world = World(system, scenario)
        self.board = Board(page or scenario["page"])
        self.runs_dir = runs_dir
        self.limits = {**LIMITS, **(limits or {})}
        self.events: list[dict] = []
        self.subscribers: list[asyncio.Queue] = []
        self.jobs: dict[str, asyncio.Task] = {}
        self.changes: list[str] = []  # what the Commander has not been told yet
        self.wake = asyncio.Event()
        self.started = time.time()
        self.outcome: str | None = None
        self.resolution: dict | None = None
        self.writeup: dict | None = None
        self.review_trigger = "intake"
        self.commander_turns = 0
        self.model_calls = 0
        self.calls = 0  # tool calls made so far
        self.tokens_in = self.tokens_out = 0
        self.tool_failures: list[dict] = []
        self.actions: list[dict] = []
        self.gate_refusals = 0
        self.false_resolutions = 0
        self.stalls = 0
        self.main: asyncio.Task | None = None

    # ---- events --------------------------------------------------------------------------------

    def emit(self, kind: str, **data) -> dict:
        event = {"seq": len(self.events) + 1, "ts": round(time.time() - self.started, 2),
                 "clock": self.world.clock(), "type": kind, **data}
        self.events.append(event)
        for queue in self.subscribers:
            queue.put_nowait(event)
        return event

    def emit_world(self) -> None:
        self.emit("world.updated", **self.world.snapshot())

    def emit_task(self, task: Task) -> None:
        self.emit("task.updated", task=asdict(task))

    async def stream(self, after: int = 0):
        """Every event after `after`, then new ones as they happen, until the run ends.

        The event list is the source of truth and the queue only says "something new arrived", so a
        subscriber that joins late, or reads slowly, still gets every event up to run.finished.
        """
        sent = max(int(after), 0)
        queue: asyncio.Queue = asyncio.Queue()
        self.subscribers.append(queue)
        try:
            while True:
                while sent < len(self.events):
                    event = self.events[sent]
                    sent += 1
                    yield event
                    if event["type"] == "run.finished":
                        return
                try:
                    await asyncio.wait_for(queue.get(), timeout=15)
                except asyncio.TimeoutError:
                    yield None  # heartbeat
        finally:
            self.subscribers.remove(queue)

    # ---- services the tools use ----------------------------------------------------------------

    async def model(self, agent: str, messages: list, schemas: list, force_tool: bool = False) -> llm.Reply:
        if self.model_calls >= self.limits["model_calls"]:
            raise OverBudget("model call budget used up")
        self.model_calls += 1
        reply = await llm.chat(messages, schemas, force_tool)
        self.tokens_in += reply.tokens_in
        self.tokens_out += reply.tokens_out
        self.emit("model.call", agent=agent, model=reply.model, ms=reply.ms, tokens_in=reply.tokens_in,
                  tokens_out=reply.tokens_out, n=self.model_calls)
        return reply

    def note_tool_failure(self, tool: str, message: str) -> None:
        self.tool_failures.append({"tool": tool, "message": message, "clock": self.world.clock()})

    async def ask(self, question: str, why: str, options: list) -> str:
        item = {"id": self.board.next_id("Q"), "question": question, "why": why, "options": options, "answer": None}
        self.board.questions.append(item)
        self.emit("question.asked", question=dict(item))  # a copy: the answer is written into item later
        self.emit("agent.state", agent="commander", state="waiting", task=None)
        answer = (await self.human.answer(self, item) or "").strip() or "(no answer)"
        item["answer"] = answer
        self.board.constraints.append(f'Asked "{question}" - the human answered: "{answer}"')
        self.emit("question.answered", id=item["id"], answer=answer)
        return answer

    async def gate(self, approval: Approval, task: Task | None) -> dict:
        """Put a proposed change in front of the human and wait for the decision."""
        self.board.approvals[approval.id] = approval
        if task:
            task.status = "waiting"
            self.emit_task(task)
        self.emit("approval.requested", approval=asdict(approval))
        self.emit("agent.state", agent=approval.by, state="waiting", task=task.id if task else None)
        decision = await self.human.decide(self, approval)
        approval.status = decision.get("decision", "rejected")
        approval.note = decision.get("note", "")
        if approval.status == "modified" and decision.get("params"):
            edited = decision["params"]
            # The human may change the values, not skip the checks the Operator's proposal had to pass.
            if approval.kind == "action" and check_params(approval.action, edited):
                approval.status = "approved"
                approval.note = (approval.note + " " if approval.note else "") + \
                    f"(the edit was not usable: {check_params(approval.action, edited)}; original values kept)"
            elif approval.kind == "status_update" and len(str(edited.get("text") or "").strip()) < 20:
                approval.status = "approved"
            else:
                approval.params = edited
        self.emit("approval.resolved", id=approval.id, decision=approval.status, note=approval.note,
                  params=approval.params)
        if task:
            task.status = "running"
            self.emit_task(task)
        return {"decision": approval.status, "note": approval.note, "params": approval.params}

    def record_action(self, approval: Approval, result: dict) -> None:
        self.actions.append({"action": approval.action, "service": approval.service, "params": approval.params,
                             "accepted": result["accepted"], "kind": self.world.action_log[-1]["kind"]})
        self.emit("action.executed", approval=approval.id, action=approval.action, service=approval.service,
                  params=approval.params, accepted=result["accepted"], message=result["message"])
        self.emit_world()

    def cancel_task(self, task: Task, reason: str) -> None:
        task.status, task.reason = "cancelled", reason
        job = self.jobs.pop(task.id, None)
        if job:
            job.cancel()
            self.emit("agent.state", agent=task.owner, state="idle", task=None)
        for approval in self.board.approvals.values():
            if approval.task == task.id and approval.status == "pending":
                approval.status = "withdrawn"
                self.human.withdraw(approval.id)
                self.emit("approval.resolved", id=approval.id, decision="withdrawn", note=reason, params=approval.params)
        self.emit_task(task)

    def save_writeup(self, title: str, markdown: str) -> str:
        doc_id = f"pm-{self.id}"
        text = (f"---\nid: {doc_id}\ntitle: {title}\nkind: postmortem\nservice: "
                f"{self.scenario['expected']['root_service']}\nupdated: filed by Nightshift\nowner: on-call\n---\n\n{markdown}\n")
        self.kb.add(text)
        self.writeup = {"id": doc_id, "title": title, "markdown": markdown}
        self.emit("writeup.filed", id=doc_id, title=title, markdown=markdown)
        return doc_id

    def say(self, text: str) -> None:
        """The human speaks mid-run. It becomes a constraint and triggers a re-plan."""
        text = text.strip()
        if not text:
            return
        self.board.constraints.append(f"The human said at {self.world.clock()[:5]}: {text}")
        self.changes.append(f"NEW INSTRUCTION FROM THE HUMAN: {text}")
        self.emit("user.message", text=text)
        self.wake.set()

    def stop(self) -> None:
        if self.main and not self.main.done():
            self.main.cancel()

    # ---- briefs --------------------------------------------------------------------------------

    def _digest(self) -> str:
        return self.board.digest(self.world.health(), self.world.clock())

    def _references(self) -> str:
        cited = [ref for e in self.board.evidence for ref in e.refs if ref in self.board.refs]
        seen, lines = set(), []
        for ref in cited[-40:]:
            if ref not in seen:
                seen.add(ref)
                lines.append(f"- {ref}: {self.board.refs[ref]['summary']}")
        return "\n".join(lines) or "- none yet"

    def _services(self) -> str:
        return "\n".join(f"- {s['id']} ({s['tier']}): {s['about']}" for s in self.system["services"])

    def commander_brief(self, trigger: str) -> str:
        changes = "\n".join(f"- {c}" for c in self.changes) or "- nothing; this is your first look"
        b = self.board
        return (f"{self._digest()}\n\nSERVICES\n{self._services()}\n\nWHY YOU ARE BEING CALLED\n{trigger}\n\n"
                f"WHAT HAS CHANGED SINCE YOUR LAST TURN\n{changes}\n\n"
                f"BUDGET\ntasks {len(b.tasks)} of {self.limits['tasks']}; your turns {self.commander_turns} of "
                f"{self.limits['commander_turns']}; questions asked {len(b.questions)} of {self.limits['questions']}")

    def worker_brief(self, task: Task) -> str:
        return (f"{self._digest()}\n\nREFERENCES CITED ON THE BOARD\n{self._references()}\n\n"
                f"YOUR TASK {task.id}: {task.title}\n{task.detail}\n"
                f"Service: {task.service or 'not specified'}\n\nDo this task and submit.")

    # ---- the loop ------------------------------------------------------------------------------

    async def execute(self) -> None:
        self.emit("run.started", id=self.id, scenario=self.scenario["id"], title=self.scenario["title"],
                  objective=self.board.objective, company=self.system["company"], limits=self.limits)
        self.emit_world()
        try:
            await self._loop()
        except asyncio.CancelledError:
            self._finish("stopped", "You stopped the run.")
        except OverBudget as exc:
            self._finish("handed_over", f"The crew ran out of budget: {exc}.")
        except llm.ModelError as exc:
            self._finish("error", exc.message)
        except Exception as exc:  # never leave the screen hanging on an internal error
            self._finish("error", f"Internal error: {type(exc).__name__}: {exc}")
            raise

    async def _loop(self) -> None:
        await self._commander("A page just arrived. Understand it, ask what is missing, and make the first plan.")
        while self.outcome is None:
            self._launch_ready()
            for task in self.board.stuck():
                self.cancel_task(task, "a task it depended on did not finish")
                self.changes.append(f"{task.id} was cancelled because a task it depended on did not finish")
            idle = not self.jobs
            if self.changes or idle:
                if idle and not self.changes:
                    self.stalls += 1
                    if self.stalls > 2:
                        self._finish("handed_over", "The crew stopped making progress.")
                        break
                    trigger = "Nothing is running and nothing is ready. Add the next tasks, declare resolved, or hand over."
                else:
                    self.stalls = 0
                    trigger = "The board changed. Read what changed and revise the plan if needed."
                await self._commander(trigger)
                continue
            self.wake.clear()
            waiter = asyncio.ensure_future(self.wake.wait())
            await asyncio.wait([*self.jobs.values(), waiter], return_when=asyncio.FIRST_COMPLETED)
            waiter.cancel()
            await self._collect()

    def _launch_ready(self) -> None:
        busy = {self.board.tasks[tid].owner for tid in self.jobs}
        for task in self.board.ready():
            if len(self.jobs) >= self.limits["parallel"]:
                break
            if task.owner in busy:
                continue
            busy.add(task.owner)
            task.status = "running"
            self.emit_task(task)
            self.jobs[task.id] = asyncio.ensure_future(self._work(task))

    async def _collect(self) -> None:
        for task_id, job in list(self.jobs.items()):
            if not job.done():
                continue
            del self.jobs[task_id]
            if job.cancelled():
                continue
            error = job.exception()
            if isinstance(error, (OverBudget, llm.ModelError)) and (
                    isinstance(error, OverBudget) or error.code in FATAL):
                raise error
            if error:
                task = self.board.tasks[task_id]
                task.status = "failed"
                task.result = getattr(error, "message", None) or f"{type(error).__name__}: {error}"
                self.emit_task(task)
                self.changes.append(f"{task.id} ({task.owner}) FAILED: {task.result}")

    async def _commander(self, trigger: str) -> None:
        if self.commander_turns >= self.limits["commander_turns"]:
            raise OverBudget("the Commander used all of its turns")
        self.commander_turns += 1
        self.review_trigger = trigger
        brief = self.commander_brief(trigger)
        self.changes = []
        result = await run_agent(self, "commander", None, brief)
        self.emit("agent.state", agent="commander", state="idle", task=None)
        final = result.final or {}
        if final.get("kind") == "resolved":
            self.resolution = final
            await self._close_out()
        elif final.get("kind") == "handover":
            self._finish("handed_over", final.get("summary", ""), needs=final.get("what_is_needed", ""))
        elif final.get("kind") != "plan":
            self.changes.append("Your last turn ended without revise_plan, declare_resolved or hand_over.")

    async def _work(self, task: Task, closing: bool = False) -> None:
        """One agent does one task, then its report is written onto the board."""
        result = await run_agent(self, task.owner, task, self.worker_brief(task))
        self.emit("agent.state", agent=task.owner, state="idle", task=None)
        self.emit_world()
        if task.status == "cancelled":
            return
        final = result.final
        board = self.board
        if final is None:
            task.status, task.result = "failed", "did not finish within its turn limit"
        elif final["kind"] == "challenge":
            lead = board.leading()
            hyp = final.get("hypothesis") if final.get("hypothesis") in board.hypotheses else (lead.id if lead else "?")
            entry = {"hypothesis": hyp, "verdict": final.get("verdict", "weak"), "summary": final.get("summary", ""),
                     "reasons": final.get("reasons") or [], "missing_checks": final.get("missing_checks") or [],
                     "task": task.id}
            board.challenges.append(entry)
            self.emit("challenge.added", challenge=entry)
            task.status, task.result = "done", f"{entry['verdict']}: {entry['summary']}"
        else:
            known = {e.id for e in board.evidence}
            for raw in [] if closing else final.get("findings") or []:
                refs = [str(r) for r in raw.get("refs") or []]
                missing = [r for r in refs if r not in board.refs and r not in known]
                evidence = Evidence(id=board.next_id("E"), claim=raw.get("claim", ""), refs=refs, by=task.owner,
                                    task=task.id, confidence=raw.get("confidence", "medium"),
                                    hypothesis=raw.get("hypothesis") if raw.get("hypothesis") in board.hypotheses else None,
                                    stance=raw.get("stance", "neutral"), verified=bool(refs) and not missing,
                                    missing_refs=missing)
                board.evidence.append(evidence)
                self.emit("evidence.added", evidence=asdict(evidence),
                          sources={r: board.refs[r] for r in refs if r in board.refs})
            for raw in final.get("conflicts") or []:
                conflict = {"between": [str(r) for r in raw.get("between") or []],
                            "explanation": raw.get("explanation", ""), "recommendation": raw.get("recommendation", ""),
                            "by": task.owner, "task": task.id}
                board.conflicts.append(conflict)
                self.emit("conflict.added", conflict=conflict,
                          sources={r: board.refs[r] for r in conflict["between"] if r in board.refs})
            status = final.get("status", "done")
            task.status = status if status in ("done", "blocked", "failed") else "done"
            task.result = final.get("summary", "")
        self.emit_task(task)
        note = f"{task.id} ({task.owner}) {task.status.upper()}: {task.result}"
        followups = (final or {}).get("followups") or (final or {}).get("missing_checks") or []
        if followups:
            note += " Suggested next: " + "; ".join(f"{f.get('title')} ({f.get('why', '')})" for f in followups)
        self.changes.append(note)
        self.world.advance(1.5)
        self.emit_world()

    async def _close_out(self) -> None:
        """Resolution was confirmed by the health watch. The Librarian files the write-up, then we stop."""
        for task in self.board.open_tasks():
            self.cancel_task(task, "incident resolved")
        self.emit("incident.resolved", **{k: self.resolution.get(k, "") for k in ("root_cause", "fix", "summary")})
        task = Task(id=self.board.next_id("T"), title="File the incident write-up", owner="librarian",
                    detail="Write the incident up from the board and file it with file_writeup. Sections: Summary, "
                           "Timeline, Root cause, What fixed it, What we learned. Cite references in square brackets.",
                    revision=self.board.revision)
        self.board.tasks[task.id] = task
        task.status = "running"
        self.emit_task(task)
        try:
            await self._work(task, closing=True)
        except Exception as exc:  # a failed write-up must not undo a confirmed resolution
            task.status, task.result = "failed", getattr(exc, "message", None) or f"{type(exc).__name__}: {exc}"
            self.emit_task(task)
        summary = str(self.resolution.get("summary", ""))
        if self.world.unhealthy(internal_only=True):
            # Time passed while the write-up was filed. If our own services are unhealthy again the fix did not hold.
            down = ", ".join(sorted(self.world.unhealthy(internal_only=True)))
            self._finish("handed_over", f"Resolution was declared but did not hold: {down} unhealthy again. {summary}",
                         needs="Someone to look at why the fix did not last.")
        else:
            self._finish("mitigated" if self.world.unhealthy() else "resolved", summary)

    # ---- finishing -----------------------------------------------------------------------------

    def debrief(self) -> dict:
        """What happened, measured against the scenario's known answer."""
        board, expected = self.board, self.scenario["expected"]
        said = " ".join([str((self.resolution or {}).get("root_cause", ""))]
                        + [str(h.statement) for h in board.hypotheses.values() if h.status != "rejected"]).lower()
        root = expected["root_service"]
        label = self.world.services[root]["label"].lower()
        names_root = root in said or label in said
        names_cause = any(term.lower() in said for term in expected.get("root_cause_terms", []))
        docs = {m.group(1) for e in board.evidence for r in e.refs if (m := re.match(r"KB:([^#]+)", r))}
        tools = [e for e in self.events if e["type"] == "tool.call"]
        wanted = set(expected.get("should_cite", []))
        return {
            "outcome": self.outcome,
            "root_cause_found": bool(names_root and names_cause),
            "healthy_at_end": self.world.healthy(internal_only=True),
            "actions": self.actions,
            "harmful_actions": sum(1 for a in self.actions if a["kind"] == "harmful"),
            "fix_applied": any(a["kind"] == "fix" for a in self.actions),
            "approvals": {s: sum(1 for a in board.approvals.values() if a.status == s)
                          for s in ("approved", "modified", "rejected", "withdrawn")},
            "plan_revisions": board.revision,
            "tasks": {s: sum(1 for t in board.tasks.values() if t.status == s)
                      for s in ("done", "cancelled", "failed", "blocked")},
            "questions": len(board.questions),
            "tool_calls": len(tools),
            "tool_failures": len(self.tool_failures),
            "findings": len(board.evidence),
            "findings_verified": sum(1 for e in board.evidence if e.verified),
            "conflicts_flagged": len(board.conflicts),
            "documents_cited": sorted(docs),
            "expected_documents_cited": sorted(wanted & docs),
            "expected_documents": sorted(wanted),
            "gate_refusals": self.gate_refusals,
            "false_resolutions": self.false_resolutions,
            "model_calls": self.model_calls,
            "tokens_in": self.tokens_in, "tokens_out": self.tokens_out,
            "wall_seconds": round(time.time() - self.started),
            "incident_minutes": round(self.world.now, 1),
        }

    def _finish(self, outcome: str, summary: str, needs: str = "") -> None:
        if self.outcome:
            return
        self.outcome = outcome
        for job in self.jobs.values():
            job.cancel()
        self.jobs = {}
        # Nothing is left half-open on the final board: no running task, no proposal still waiting.
        for task in self.board.open_tasks():
            task.status, task.reason = "cancelled", "the run ended"
            self.emit_task(task)
        for approval in self.board.approvals.values():
            if approval.status == "pending":
                approval.status = "withdrawn"
                self.human.withdraw(approval.id)
                self.emit("approval.resolved", id=approval.id, decision="withdrawn", note="the run ended",
                          params=approval.params)
        for agent in ("commander", "investigator", "librarian", "operator", "skeptic"):
            self.emit("agent.state", agent=agent, state="idle", task=None)
        self.emit_world()
        try:
            debrief = self.debrief()
        except Exception as exc:  # the run must always be seen to end
            debrief = {"outcome": outcome, "error": f"{type(exc).__name__}: {exc}"}
        self.emit("run.finished", outcome=outcome, summary=str(summary), needs=str(needs), debrief=debrief,
                  board=self.board.as_dict(), truth={"root_cause": self.scenario["faults"][0]["title"],
                                                    "notes": self.scenario["expected"].get("notes", "")})
        self.save()

    def meta(self) -> dict:
        return {"id": self.id, "scenario": self.scenario["id"], "title": self.scenario["title"],
                "objective": self.board.objective, "outcome": self.outcome or "running",
                "started": self.started, "events": len(self.events),
                "model": llm.get_settings().model}

    def save(self) -> None:
        if not self.runs_dir:
            return
        self.runs_dir.mkdir(parents=True, exist_ok=True)
        payload = {"meta": self.meta(), "events": self.events}
        (self.runs_dir / f"{self.id}.json").write_text(json.dumps(payload, default=str), encoding="utf-8")
