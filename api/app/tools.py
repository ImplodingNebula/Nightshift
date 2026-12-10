"""The tools agents can call. Each agent is given only the tools its role needs (see TOOLSETS).

A handler receives the run, the calling agent and its task, and returns an `Out`: what the model is
told (`data`), a one-line `summary` for the screen, and for read tools a reference id that findings
can cite. Tools that change the system or speak to customers stop at the approval gate first.
"""
import asyncio
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable

from .board import AGENTS, Approval, Hypothesis, Task
from .world.sim import ToolFault

ACTIONS = {
    "restart": "Restart every pod of the service.",
    "rollback": "Return the service to its previous release.",
    "scale": "Change the number of replicas. params: {replicas}",
    "set_flag": "Turn a feature flag on or off. params: {flag, value}",
    "set_config": "Change one configuration value. params: {key, value}",
    "purge_cache": "Delete cache keys matching a pattern. params: {pattern}",
    "rotate_cert": "Issue and install a fresh internal TLS certificate.",
    "failover": "Promote the standby replica to primary.",
    "pause_job": "Pause a scheduled job. params: {job}",
}
# What each action cannot be carried out without. A proposal missing any of these never reaches the human.
NEEDS = {"scale": ["replicas"], "set_flag": ["flag", "value"], "set_config": ["key", "value"],
         "purge_cache": ["pattern"], "pause_job": ["job"]}


def check_params(action: str, params: dict) -> str | None:
    """Why these parameters cannot be carried out, or None when they can. Used for the Operator's
    proposal and again for anything the human edits at the gate."""
    if not isinstance(params, dict):
        return "params must be an object of named values"
    missing = [k for k in NEEDS.get(action, []) if params.get(k) in (None, "")]
    if missing:
        return f"{action} needs params: {', '.join(NEEDS[action])}. Missing: {', '.join(missing)}."
    if action == "scale":
        try:
            replicas = int(str(params["replicas"]).strip())
        except ValueError:
            return "replicas must be a whole number"
        if not 1 <= replicas <= 50:
            return "replicas must be between 1 and 50"
    return None


@dataclass
class Out:
    data: dict
    summary: str = ""
    ok: bool = True
    ref: str | None = None
    final: Any = None  # set by the tool that ends the agent's turn


@dataclass
class Ctx:
    run: Any  # engine.Run
    agent: str
    task: Task | None = None


@dataclass
class Tool:
    name: str
    description: str
    params: dict
    handler: Callable[[Ctx, dict], Awaitable[Out]]
    required: list = field(default_factory=list)
    ends_turn: bool = False

    def schema(self) -> dict:
        return {"type": "function", "function": {
            "name": self.name, "description": self.description,
            "parameters": {"type": "object", "properties": self.params, "required": self.required}}}


def _service(ctx: Ctx, name: str | None) -> str:
    """Accept a service id or its label; raise a message the model can act on."""
    services = ctx.run.world.services
    if name and name in services:
        return name
    wanted = (name or "").strip().lower()
    for sid, svc in services.items():
        if wanted in (sid.lower(), svc["label"].lower()):
            return sid
    raise ValueError(f"unknown service '{name}'. Services: {', '.join(services)}")


def _fail(message: str, hint: str = "") -> Out:
    data = {"error": message}
    if hint:
        data["hint"] = hint
    return Out(data=data, summary=message, ok=False)


# ---- read tools: telemetry -------------------------------------------------------------------------

async def query_logs(ctx: Ctx, a: dict) -> Out:
    try:
        service = _service(ctx, a.get("service"))
        data = ctx.run.world.logs(service, a.get("level"), a.get("contains"), a.get("minutes") or 30)
    except ToolFault as exc:
        ctx.run.note_tool_failure("query_logs", str(exc))
        return _fail(str(exc), "The log store is failing. Use another source of evidence.")
    except ValueError as exc:
        return _fail(str(exc))
    levels = ", ".join(f"{k} {v}" for k, v in sorted(data["by_level"].items())) or "no lines"
    ref = ctx.run.board.add_ref("LOG", {"tool": "query_logs", "service": service, "by": ctx.agent,
                                        "summary": f"{service} logs: {data['matched']} lines ({levels})",
                                        "detail": data["lines"][:8]})
    return Out(data={"ref": ref, **data}, summary=f"{service}: {data['matched']} lines ({levels})", ref=ref)


async def query_metrics(ctx: Ctx, a: dict) -> Out:
    try:
        service = _service(ctx, a.get("service"))
        data = ctx.run.world.metrics(service, a.get("metric") or None, a.get("minutes") or 30)
    except ToolFault as exc:
        ctx.run.note_tool_failure("query_metrics", str(exc))
        return _fail(str(exc), "The metrics store is failing. Logs, deploy history and topology still work.")
    except ValueError as exc:
        return _fail(str(exc))
    parts = [f"{name} {row['now']} (normal {row['baseline']})" for name, row in data["metrics"].items()]
    summary = f"{service}: " + "; ".join(parts[:4])
    ref = ctx.run.board.add_ref("MET", {"tool": "query_metrics", "service": service, "by": ctx.agent,
                                        "summary": summary,
                                        "detail": {n: {k: r[k] for k in ("now", "baseline", "left_baseline_at")}
                                                   for n, r in data["metrics"].items()}})
    return Out(data={"ref": ref, **data}, summary=summary, ref=ref)


async def get_deploy_history(ctx: Ctx, a: dict) -> Out:
    try:
        service = _service(ctx, a["service"]) if a.get("service") else None
        data = ctx.run.world.deploys(service)
    except ToolFault as exc:
        ctx.run.note_tool_failure("get_deploy_history", str(exc))
        return _fail(str(exc), "The deploy log is failing. Use another source of evidence.")
    except ValueError as exc:
        return _fail(str(exc))
    rows = data["deploys"]
    summary = (f"{len(rows)} releases; latest {rows[0]['service']} {rows[0]['version']} "
               f"{rows[0]['minutes_before_page']} min before the page") if rows else "no releases on record"
    ref = ctx.run.board.add_ref("DEP", {"tool": "get_deploy_history", "service": service, "by": ctx.agent,
                                        "summary": summary, "detail": rows[:5]})
    return Out(data={"ref": ref, **data}, summary=summary, ref=ref)


async def get_topology(ctx: Ctx, a: dict) -> Out:
    try:
        service = _service(ctx, a.get("service"))
    except ValueError as exc:
        return _fail(str(exc))
    data = ctx.run.world.topology(service)
    summary = f"{service} depends on {', '.join(data['depends_on']) or 'nothing'}; used by {', '.join(data['used_by']) or 'nothing'}"
    ref = ctx.run.board.add_ref("TOP", {"tool": "get_topology", "service": service, "by": ctx.agent,
                                        "summary": summary, "detail": data})
    return Out(data={"ref": ref, **data}, summary=summary, ref=ref)


async def check_health(ctx: Ctx, a: dict) -> Out:
    try:
        service = _service(ctx, a["service"]) if a.get("service") else None
    except ValueError as exc:
        return _fail(str(exc))
    health = ctx.run.world.health(service)
    bad = {n: r for n, r in health.items() if r["status"] != "ok"}
    summary = ("; ".join(f"{n} {r['status']} ({r['error_rate']}% errors)" for n, r in bad.items())
               or ("every service ok" if not service else f"{service} ok"))
    ref = ctx.run.board.add_ref("HLT", {"tool": "check_health", "service": service, "by": ctx.agent,
                                        "summary": f"at {ctx.run.world.clock()[:5]}: {summary}", "detail": health})
    return Out(data={"ref": ref, "as_of": ctx.run.world.clock(), "services": health}, summary=summary, ref=ref)


# ---- read tools: knowledge base --------------------------------------------------------------------

async def search_knowledge(ctx: Ctx, a: dict) -> Out:
    query = (a.get("query") or "").strip()
    if not query:
        return _fail("query is empty")
    hits = await asyncio.to_thread(ctx.run.kb.search, query, a.get("limit") or 5, a.get("kind") or None)
    for hit in hits:
        ctx.run.board.add_ref("KB", {"ref": hit["ref"], "tool": "search_knowledge", "by": ctx.agent,
                                     "summary": f"{hit['title']} - {hit['heading']} ({hit['kind']}, updated {hit['updated']})",
                                     "detail": {"text": hit["text"], "doc": hit["doc"], "kind": hit["kind"],
                                                "updated": hit["updated"], "heading": hit["heading"]}})
    if not hits:
        return Out(data={"results": [], "note": "No passage matched. Do not guess what a document might say."},
                   summary=f'"{query}": nothing found')
    names = ", ".join(h["ref"].removeprefix("KB:") for h in hits)
    return Out(data={"search_mode": ctx.run.kb.mode, "results": hits}, summary=f'"{query}": {names}',
               ref=hits[0]["ref"])


async def read_document(ctx: Ctx, a: dict) -> Out:
    doc = ctx.run.kb.read((a.get("doc_id") or "").removeprefix("KB:").split("#")[0])
    if not doc:
        return _fail(f"no document with id '{a.get('doc_id')}'", "Use search_knowledge to find document ids.")
    for section in doc["sections"]:
        ctx.run.board.add_ref("KB", {"ref": section["ref"], "tool": "read_document", "by": ctx.agent,
                                     "summary": f"{doc.get('title')} - {section['heading']} ({doc.get('kind')}, updated {doc.get('updated')})",
                                     "detail": {"text": section["text"], "doc": doc["id"], "kind": doc.get("kind"),
                                                "updated": doc.get("updated"), "heading": section["heading"]}})
    return Out(data=doc, summary=f"{doc['id']}: {len(doc['sections'])} sections", ref=f"KB:{doc['id']}#1")


async def file_writeup(ctx: Ctx, a: dict) -> Out:
    title, markdown = (a.get("title") or "").strip(), (a.get("markdown") or "").strip()
    if not title or len(markdown) < 200:
        return _fail("a write-up needs a title and a full markdown body with ## sections")
    doc_id = ctx.run.save_writeup(title, markdown)
    return Out(data={"filed": True, "doc_id": doc_id,
                     "note": "The write-up is now part of the knowledge base for future incidents."},
               summary=f"filed {doc_id}", ref=f"KB:{doc_id}#1")


# ---- tools that stop at the gate -------------------------------------------------------------------

async def propose_action(ctx: Ctx, a: dict) -> Out:
    run, board = ctx.run, ctx.run.board
    action = (a.get("action") or "").strip()
    if action not in ACTIONS:
        return _fail(f"unknown action '{action}'. Allowed: {', '.join(ACTIONS)}")
    try:
        service = _service(ctx, a.get("service"))
    except ValueError as exc:
        return _fail(str(exc))
    if run.world.services[service]["tier"] == "external":
        return _fail(f"{service} is a third party. We cannot change it.",
                     "Look for a mitigation on our own services, or a status update.")
    raw = a.get("params") or {}
    params = {k: v for k, v in raw.items() if v not in (None, "")} if isinstance(raw, dict) else raw
    problem = check_params(action, params)
    if problem:
        return _fail(f"{problem} Nothing was sent to the human.",
                     "Call propose_action again with every parameter filled in.")
    lead = board.leading()
    review = board.challenge_for(lead.id) if lead else None
    if not review or review["verdict"] == "refuted":
        run.gate_refusals += 1
        why = ("the Skeptic refuted the leading theory" if review else
               "the leading theory has not been reviewed by the Skeptic")
        return _fail(f"Gate policy: no change may be proposed while {why}.",
                     "Submit your report as blocked and ask the Commander for a Skeptic review first.")
    approval = Approval(id=board.next_id("A"), kind="action", action=action, service=service,
                        params=params, rationale=a.get("rationale", ""),
                        risk=a.get("risk", ""), rollback_plan=a.get("rollback_plan", ""),
                        refs=[r for r in a.get("evidence_refs") or [] if r in board.refs],
                        by=ctx.agent, task=ctx.task.id if ctx.task else None)
    decision = await run.gate(approval, ctx.task)
    if decision["decision"] == "rejected":
        note = decision.get("note") or "no reason given"
        board.constraints.append(f"The human REJECTED {action} on {service}: {note}")
        return Out(data={"decision": "rejected", "human_note": note,
                         "instruction": "Do not propose this again. Report back as blocked with the human's note."},
                   summary=f"rejected: {note}", ok=False)
    params = decision.get("params") or approval.params
    result = run.world.apply(action, service, params)
    approval.outcome = result["message"]
    run.record_action(approval, result)
    ref = board.add_ref("ACT", {"tool": "propose_action", "service": service, "by": ctx.agent,
                                "summary": f"{action} {service}: {result['message']}", "detail": result})
    return Out(data={"ref": ref, "decision": decision["decision"], "human_note": decision.get("note", ""),
                     **result}, summary=result["message"], ok=result["accepted"], ref=ref)


async def post_status_update(ctx: Ctx, a: dict) -> Out:
    run, board = ctx.run, ctx.run.board
    text = (a.get("text") or "").strip()
    if len(text) < 20:
        return _fail("the update text is too short to post")
    audience = a.get("audience") or "customers"
    approval = Approval(id=board.next_id("A"), kind="status_update", action="post_status_update", service=None,
                        params={"audience": audience, "text": text}, rationale=a.get("rationale", ""),
                        risk="Customers and support staff will read this.", rollback_plan="Post a correction.",
                        refs=[], by=ctx.agent, task=ctx.task.id if ctx.task else None)
    decision = await run.gate(approval, ctx.task)
    if decision["decision"] == "rejected":
        return Out(data={"decision": "rejected", "human_note": decision.get("note", "")},
                   summary="status update rejected", ok=False)
    params = decision.get("params") or approval.params
    posted = run.world.post_status(params.get("audience", audience), params.get("text", text))
    approval.outcome = "posted"
    run.emit("status.posted", audience=posted["audience"], text=params.get("text", text))
    return Out(data={"decision": decision["decision"], **posted}, summary=f"posted to {posted['audience']}")


# ---- tools that end a worker's turn ----------------------------------------------------------------

async def submit_report(ctx: Ctx, a: dict) -> Out:
    return Out(data={"received": True}, summary=a.get("summary", ""), final={"kind": "report", **a})


async def submit_challenge(ctx: Ctx, a: dict) -> Out:
    return Out(data={"received": True}, summary=f"{a.get('verdict', '?')}: {a.get('summary', '')}",
               final={"kind": "challenge", **a})


# ---- the Commander's tools -------------------------------------------------------------------------

async def ask_user(ctx: Ctx, a: dict) -> Out:
    question = (a.get("question") or "").strip()
    if not question:
        return _fail("question is empty")
    same = " ".join(question.lower().split())
    for asked in ctx.run.board.questions:
        if " ".join(asked["question"].lower().split()) == same and asked.get("answer"):
            # The human is never asked the same thing twice; the earlier answer is handed back.
            return Out(data={"answer": asked["answer"], "note": "You already asked this. This is the answer given."},
                       summary=f"already answered: {asked['answer']}")
    if len(ctx.run.board.questions) >= ctx.run.limits["questions"]:
        return _fail("Question budget used up. Plan with what you know and state your assumptions.")
    answer = await ctx.run.ask(question, a.get("why", ""), a.get("options") or [])
    return Out(data={"answer": answer}, summary=answer)


async def revise_plan(ctx: Ctx, a: dict) -> Out:
    run, board = ctx.run, ctx.run.board
    board.assessment = a.get("assessment", "")
    problems = []
    squash = lambda text: " ".join(str(text or "").lower().split())
    for raw in a.get("hypotheses") or []:
        if not isinstance(raw, dict):
            problems.append("a hypothesis entry was not an object and was ignored")
            continue
        # A theory restated without its id is the same theory, not a new one.
        existing = board.hypotheses.get(raw.get("id", "")) or next(
            (h for h in board.hypotheses.values() if squash(h.statement) == squash(raw.get("statement"))), None)
        try:
            confidence = max(0.0, min(1.0, float(raw.get("confidence", 0.3) or 0)))
        except (TypeError, ValueError):
            confidence = existing.confidence if existing else 0.3
        status = raw.get("status") if raw.get("status") in ("open", "confirmed", "rejected") else "open"
        if existing:
            existing.statement = raw.get("statement") or existing.statement
            existing.confidence, existing.status = confidence, status
            hyp = existing
        else:
            if not str(raw.get("statement") or "").strip():
                problems.append("a hypothesis without a statement was ignored")
                continue
            hyp = Hypothesis(id=board.next_id("H"), statement=str(raw["statement"]), confidence=confidence,
                             status=status, service=raw.get("service"))
            board.hypotheses[hyp.id] = hyp
        run.emit("hypothesis.updated", hypothesis=hyp.__dict__ | {})
    cancelled = []
    for raw in a.get("cancel_tasks") or []:
        raw = raw if isinstance(raw, dict) else {"id": str(raw)}
        task = board.tasks.get(raw.get("id", ""))
        if not task or task.status not in ("pending", "running", "waiting"):
            continue
        run.cancel_task(task, raw.get("reason", "no longer needed"))
        cancelled.append(task.id)
    keys, added = {}, []
    for raw in a.get("add_tasks") or []:
        if not isinstance(raw, dict):
            problems.append("a task entry was not an object and was ignored")
            continue
        owner = (raw.get("owner") or "").lower()
        if owner not in AGENTS or owner == "commander":
            problems.append(f"task '{raw.get('title')}' has no valid owner (use investigator, librarian, operator or skeptic)")
            continue
        if owner == "skeptic" and not board.leading():
            # A review needs a written theory to attach to; without one the gate could never see the review.
            problems.append(f"'{raw.get('title')}' was NOT added: there is no theory on the board for the Skeptic to "
                            "review. State it in `hypotheses` in this same call, then add the task again.")
            continue
        if len(board.tasks) >= run.limits["tasks"]:
            problems.append("task budget used up; no more tasks can be added")
            break
        title = " ".join((raw.get("title") or "").lower().split())
        # Only work that is still going or already done counts as a duplicate: redoing a blocked task is fine.
        twin = next((t for t in list(board.tasks.values()) + added if t.owner == owner
                     and t.status in ("pending", "running", "waiting", "done")
                     and " ".join(t.title.lower().split()) == title), None)
        if twin:
            keys[raw.get("key") or twin.id] = twin.id
            problems.append(f"'{raw.get('title')}' is already on the plan as {twin.id} ({twin.status}); not added again")
            continue
        task = Task(id=board.next_id("T"), title=raw.get("title", "untitled"), owner=owner,
                    detail=raw.get("detail", ""), service=raw.get("service") or None, revision=board.revision + 1)
        keys[raw.get("key") or task.id] = task.id
        deps, dead = [], None
        for dep in raw.get("depends_on") or []:
            dep_id = keys.get(dep, dep)
            if dep_id in board.tasks and board.tasks[dep_id].status in ("failed", "blocked", "cancelled"):
                dead = board.tasks[dep_id]
            elif dep_id in board.tasks or dep_id in [t.id for t in added]:
                deps.append(dep_id)
            else:
                problems.append(f"{task.id} depends on unknown task '{dep}', dependency dropped")
        if dead:
            # A task that waits on a dead one can never start, so it is not added at all.
            board._counters["T"] -= 1
            keys.pop(raw.get("key") or task.id, None)
            problems.append(f"'{task.title}' was NOT added: it depends on {dead.id}, which is {dead.status} and will never "
                            f"run again. Add a new task that redoes {dead.id}'s work, and depend on that one instead.")
            continue
        task.depends_on = deps
        if task.service and task.service not in run.world.services:
            task.service = None
        board.tasks[task.id] = task
        added.append(task)
    # Gate policy, applied to the plan: a change cannot be proposed before the Skeptic has reviewed the leading
    # theory, so an Operator task planned without that review waits for the Skeptic's task.
    lead = board.leading()
    if not (lead and board.challenge_for(lead.id)):
        review = next((t for t in board.tasks.values() if t.owner == "skeptic"
                       and t.status in ("pending", "running", "waiting")), None)
        for task in added:
            if task.owner != "operator":
                continue
            if review and review.id not in task.depends_on:
                task.depends_on.append(review.id)
                problems.append(f"{task.id} will wait for the Skeptic's review {review.id} (gate policy)")
            elif not review:
                problems.append(f"{task.id} is an Operator task but no Skeptic review exists or is planned: the gate "
                                "will refuse any change it proposes. Add a skeptic task.")
    if added or cancelled:
        board.revision += 1
        run.emit("plan.revised", revision=board.revision, reason=a.get("reason", ""), assessment=board.assessment,
                 added=[t.__dict__ | {} for t in added], cancelled=cancelled, trigger=run.review_trigger)
        summary = f"plan v{board.revision}: +{len(added)} tasks" + (f", -{len(cancelled)} cancelled" if cancelled else "")
    else:
        run.emit("plan.reviewed", revision=board.revision, assessment=board.assessment, reason=a.get("reason", ""))
        summary = f"plan v{board.revision} kept"
    data = {"revision": board.revision, "added": [t.id for t in added], "cancelled": cancelled, "problems": problems}
    if problems and (added or cancelled):
        # The turn ends here, so what was refused is carried into the Commander's next brief.
        run.changes.extend(f"From your last plan change: {p}" for p in problems)
    if problems and not added and not cancelled and a.get("add_tasks"):
        # Nothing the Commander asked for went in: the turn stays open so it can read why and correct the plan.
        return Out(data=data | {"instruction": "Nothing was added. Fix the problems and call revise_plan again."},
                   summary="plan not changed: " + problems[0], ok=False)
    return Out(data=data, summary=summary,
               final={"kind": "plan", "added": len(added), "cancelled": len(cancelled)})


async def declare_resolved(ctx: Ctx, a: dict) -> Out:
    run = ctx.run
    run.world.advance(5)  # watch the system for a few minutes before believing it
    run.emit_world()
    bad = run.world.unhealthy(internal_only=True)
    if bad:
        health = run.world.health()
        detail = "; ".join(f"{n} is {health[n]['status']} ({health[n]['error_rate']}% errors)" for n in bad)
        run.false_resolutions += 1
        return _fail(f"Not resolved. After five more minutes of watching: {detail}.",
                     "The fix did not hold or was not the real fix. Revise the plan.")
    return Out(data={"confirmed": True}, summary="health confirmed after a five minute watch",
               final={"kind": "resolved", **a})


async def hand_over(ctx: Ctx, a: dict) -> Out:
    return Out(data={"received": True}, summary=a.get("summary", ""), final={"kind": "handover", **a})


# ---- tool definitions ------------------------------------------------------------------------------

S = {"type": "string"}
REFS = {"type": "array", "items": S, "description": "Reference ids exactly as returned by tools, for example LOG-2 or KB:rb-payments-pool#3"}

T = {t.name: t for t in [
    Tool("query_logs", "Read recent log lines from one service. Filter by minimum level and by a substring.",
         {"service": S, "level": {"type": "string", "enum": ["DEBUG", "INFO", "WARN", "ERROR"]},
          "contains": S, "minutes": {"type": "integer", "description": "How far back to look, up to 60"}},
         query_logs, ["service"]),
    Tool("query_metrics", "Read metrics for one service over a recent window: current value, normal value, "
         "range, and when it left its normal range. Omit metric to get every metric the service has.",
         {"service": S, "metric": S, "minutes": {"type": "integer"}}, query_metrics, ["service"]),
    Tool("get_deploy_history", "List recent releases with their notes. Omit service to see every service.",
         {"service": S}, get_deploy_history),
    Tool("get_topology", "Describe one service: what it does, what it depends on, what uses it, its version, "
         "replicas, config values and feature flags.", {"service": S}, get_topology, ["service"]),
    Tool("check_health", "Current status of one service or, with no service, of all of them.",
         {"service": S}, check_health),
    Tool("search_knowledge", "Search runbooks, past incident write-ups, service notes and policies. Returns "
         "passages with a reference id, the document kind and the date it was last updated.",
         {"query": S, "kind": {"type": "string", "enum": ["runbook", "postmortem", "service", "policy"]},
          "limit": {"type": "integer"}}, search_knowledge, ["query"]),
    Tool("read_document", "Read a whole knowledge base document by its id.", {"doc_id": S}, read_document, ["doc_id"]),
    Tool("file_writeup", "File the incident write-up into the knowledge base. Markdown with ## sections: "
         "Summary, Timeline, Root cause, What fixed it, What we learned. Cite reference ids in square brackets.",
         {"title": S, "markdown": S}, file_writeup, ["title", "markdown"]),
    Tool("propose_action", "Propose one change to a service. It is put in front of the human, who approves, "
         "edits or rejects it; if approved it is carried out and you get the result. Actions: "
         + " ".join(f"{k}: {v}" for k, v in ACTIONS.items()),
         {"action": {"type": "string", "enum": list(ACTIONS)}, "service": S,
          "params": {"type": "object", "description": "What the action needs: scale {replicas}, set_flag {flag, value}, "
                     "set_config {key, value}, purge_cache {pattern}, pause_job {job}. Leave empty for the others.",
                     "properties": {"flag": {"type": "string", "description": "Feature flag name"},
                                    "key": {"type": "string", "description": "Configuration key"},
                                    "value": {"type": "string", "description": "New value, for example false or 40"},
                                    "replicas": {"type": "integer"},
                                    "pattern": {"type": "string", "description": "Cache key pattern, * for all"},
                                    "job": {"type": "string", "description": "Job name"}}},
          "rationale": {"type": "string", "description": "Why this action, in two sentences, for the human"},
          "risk": {"type": "string", "description": "What could go wrong"},
          "rollback_plan": {"type": "string", "description": "How to undo it"},
          "evidence_refs": REFS}, propose_action, ["action", "service", "rationale", "risk", "rollback_plan"]),
    Tool("post_status_update", "Draft a status update for people outside the crew. It is put in front of the "
         "human before anything is posted.",
         {"audience": {"type": "string", "enum": ["customers", "support", "internal"]}, "text": S, "rationale": S},
         post_status_update, ["audience", "text"]),
    Tool("submit_report", "Finish your task and report to the board. Every finding must cite the reference ids "
         "it rests on; a finding without a real reference is marked unverified.",
         {"status": {"type": "string", "enum": ["done", "blocked", "failed"]},
          "summary": {"type": "string", "description": "Two sentences at most"},
          "findings": {"type": "array", "items": {"type": "object", "properties": {
              "claim": S, "refs": REFS, "confidence": {"type": "string", "enum": ["low", "medium", "high"]},
              "hypothesis": {"type": "string", "description": "Theory id this bears on, if any"},
              "stance": {"type": "string", "enum": ["supports", "contradicts", "neutral"]}},
              "required": ["claim", "refs"]}},
          "conflicts": {"type": "array", "description": "Sources that disagree with each other", "items": {
              "type": "object", "properties": {"between": REFS, "explanation": S, "recommendation": S},
              "required": ["between", "explanation", "recommendation"]}},
          "followups": {"type": "array", "description": "Work you suggest the Commander adds", "items": {
              "type": "object", "properties": {"title": S, "owner": S, "why": S}, "required": ["title", "why"]}}},
         submit_report, ["status", "summary"], ends_turn=True),
    Tool("submit_challenge", "Give your verdict on the theory you were asked to challenge.",
         {"hypothesis": {"type": "string", "description": "Theory id, for example H1"},
          "verdict": {"type": "string", "enum": ["holds", "weak", "refuted"]},
          "summary": S,
          "reasons": {"type": "array", "items": {"type": "object", "properties": {"point": S, "refs": REFS},
                                                   "required": ["point"]}},
          "missing_checks": {"type": "array", "items": {"type": "object", "properties": {
              "title": S, "owner": S, "why": S}, "required": ["title", "why"]}}},
         submit_challenge, ["hypothesis", "verdict", "summary"], ends_turn=True),
    Tool("ask_user", "Ask the human one question when the answer would change what the crew does or may do. "
         "Offer short answer options when you can.",
         {"question": S, "why": {"type": "string", "description": "What the answer changes"},
          "options": {"type": "array", "items": S}}, ask_user, ["question", "why"]),
    Tool("revise_plan", "Write your current assessment and theories to the board and change the plan: add "
         "tasks, cancel tasks. Call it once per turn; it ends your turn.",
         {"assessment": {"type": "string", "description": "What the crew knows now, three sentences at most"},
          "reason": {"type": "string", "description": "Why the plan is changing, one sentence"},
          "hypotheses": {"type": "array", "items": {"type": "object", "properties": {
              "id": {"type": "string", "description": "Existing theory id to update; omit for a new theory"},
              "statement": S, "confidence": {"type": "number"},
              "status": {"type": "string", "enum": ["open", "confirmed", "rejected"]}, "service": S},
              "required": ["statement", "confidence"]}},
          "add_tasks": {"type": "array", "items": {"type": "object", "properties": {
              "key": {"type": "string", "description": "Short label so later tasks in this call can depend on it"},
              "title": S, "owner": {"type": "string", "enum": ["investigator", "librarian", "operator", "skeptic"]},
              "detail": {"type": "string", "description": "What exactly to find out or do, and what done looks like"},
              "service": {"type": "string", "description": "The service this task concerns, if one"},
              "depends_on": {"type": "array", "items": S, "description": "Task ids or keys that must finish first"}},
              "required": ["title", "owner", "detail"]}},
          "cancel_tasks": {"type": "array", "items": {"type": "object", "properties": {"id": S, "reason": S},
                                                         "required": ["id", "reason"]}}},
         revise_plan, ["assessment", "reason"], ends_turn=True),
    Tool("declare_resolved", "Declare the incident over. The system is watched for five more minutes first; "
         "if anything is still unhealthy the declaration is refused.",
         {"root_cause": S, "fix": S, "summary": S, "evidence_refs": REFS},
         declare_resolved, ["root_cause", "fix", "summary"], ends_turn=True),
    Tool("hand_over", "Stop and hand the incident to the human when the crew cannot make progress.",
         {"summary": S, "what_is_needed": S}, hand_over, ["summary", "what_is_needed"], ends_turn=True),
]}

TOOLSETS = {
    "commander": ["ask_user", "revise_plan", "declare_resolved", "hand_over"],
    "investigator": ["query_logs", "query_metrics", "get_deploy_history", "get_topology", "check_health", "submit_report"],
    "librarian": ["search_knowledge", "read_document", "file_writeup", "submit_report"],
    "operator": ["check_health", "get_topology", "propose_action", "post_status_update", "submit_report"],
    "skeptic": ["query_logs", "query_metrics", "get_deploy_history", "search_knowledge", "submit_challenge"],
}
