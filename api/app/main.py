"""FastAPI app. Run from api/:  uvicorn app.main:app"""
import asyncio
import json
import time
import uuid
from pathlib import Path

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .config import get_settings
from .engine import Run, WebHuman
from .tools import check_params
from .errors import fail
from .kb import KnowledgeBase
from .tools import ACTIONS
from .world.sim import World


class StartBody(BaseModel):
    scenario: str
    page: str | None = None


class AnswerBody(BaseModel):
    id: str
    text: str


class DecisionBody(BaseModel):
    id: str
    decision: str  # approved | modified | rejected
    params: dict | None = None
    note: str = ""


class MessageBody(BaseModel):
    text: str


def load_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def scenarios(data: Path) -> dict:
    found = {p.stem: load_json(p) for p in sorted((data / "scenarios").glob("*.json"))}
    return dict(sorted(found.items(), key=lambda item: item[1].get("order", 99)))


def saved_runs(data: Path) -> dict[str, Path]:
    """Saved traces by id: the featured ones shipped with the project, then local ones."""
    out = {}
    for folder in (data / "runs" / "featured", data / "runs"):
        if folder.is_dir():
            for path in sorted(folder.glob("*.json")):
                out[path.stem] = path
    return out


def create_app() -> FastAPI:
    app = FastAPI(title="Nightshift")
    live: dict[str, Run] = {}

    def data() -> Path:
        return get_settings().data_dir

    def run_or_404(run_id: str) -> Run:
        if run_id not in live:
            raise fail(404, "no_run", "That run is not live. It may have finished; replay it from the saved runs.")
        return live[run_id]

    @app.exception_handler(RequestValidationError)
    async def bad_request(_request, _exc):
        return JSONResponse(status_code=400, content={"detail": {
            "code": "invalid_request", "message": "The request was incomplete."}})

    @app.get("/api/health")
    def health():
        s = get_settings()
        return {"status": "ok", "provider": s.provider, "model": s.model, "configured": s.configured}

    @app.get("/api/system")
    def system():
        return load_json(data() / "system.json") | {"actions": ACTIONS}

    @app.get("/api/scenarios")
    def list_scenarios():
        system = load_json(data() / "system.json")
        rows = []
        for sc in scenarios(data()).values():
            row = {k: sc.get(k) for k in ("id", "title", "summary", "page", "demonstrates", "start_clock", "order")}
            # For the map on the first screen: where the fault starts, and what the simulator says
            # is already unhealthy at the moment the page goes out.
            row["root"] = sc["expected"]["root_service"]
            row["hit"] = {name: h for name, h in World(system, sc).health().items() if h["status"] != "ok"}
            rows.append(row)
        return rows

    @app.get("/api/kb")
    def kb_list():
        return KnowledgeBase(data() / "kb").listing()

    @app.get("/api/kb/{doc_id}")
    def kb_doc(doc_id: str):
        for run in live.values():  # a write-up filed during a live run exists only in that run's index
            if doc := run.kb.read(doc_id):
                return doc
        doc = KnowledgeBase(data() / "kb").read(doc_id)
        if not doc:
            raise fail(404, "no_document", "No knowledge base document has that id.")
        return doc

    @app.post("/api/runs")
    async def start(body: StartBody):
        s = get_settings()
        if not s.configured:
            raise fail(503, "no_provider", f"No model provider is configured. Add {s.key_var} to .env, or replay a saved run.")
        found = scenarios(data())
        if body.scenario not in found:
            raise fail(404, "no_scenario", "That scenario does not exist.")
        run_id = f"{time.strftime('%m%d-%H%M%S')}-{uuid.uuid4().hex[:4]}"
        run = Run(run_id, load_json(data() / "system.json"), found[body.scenario], KnowledgeBase(data() / "kb"),
                  WebHuman(), page=(body.page or "").strip() or None, runs_dir=data() / "runs")
        live[run_id] = run
        run.main = asyncio.create_task(run.execute())
        return {"id": run_id}

    @app.get("/api/runs")
    def list_runs():
        rows = []
        for run_id, path in saved_runs(data()).items():
            meta = load_json(path)["meta"]
            rows.append(meta | {"featured": path.parent.name == "featured", "live": False})
        rows += [run.meta() | {"featured": False, "live": True} for run in live.values() if run.outcome is None]
        return sorted(rows, key=lambda r: (-int(r.get("featured", False)), -float(r.get("started", 0))))

    @app.get("/api/runs/{run_id}/trace")
    def trace(run_id: str):
        if run_id in live:
            return {"meta": live[run_id].meta(), "events": live[run_id].events}
        path = saved_runs(data()).get(run_id)
        if not path:
            raise fail(404, "no_run", "No saved run has that id.")
        return load_json(path)

    @app.get("/api/runs/{run_id}/events")
    async def events(run_id: str, after: int = 0):
        run = run_or_404(run_id)

        async def feed():
            async for event in run.stream(after):
                yield ": keep-alive\n\n" if event is None else f"data: {json.dumps(event, default=str)}\n\n"

        return StreamingResponse(feed(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    @app.post("/api/runs/{run_id}/answer")
    async def answer(run_id: str, body: AnswerBody):
        human = run_or_404(run_id).human
        if not isinstance(human, WebHuman) or not human.resolve(body.id, body.text):
            raise fail(409, "not_waiting", "That question is no longer waiting for an answer.")
        return {"ok": True}

    @app.post("/api/runs/{run_id}/decision")
    async def decision(run_id: str, body: DecisionBody):
        if body.decision not in ("approved", "modified", "rejected"):
            raise fail(400, "invalid_request", "A decision must be approved, modified or rejected.")
        run = run_or_404(run_id)
        human = run.human
        approval = run.board.approvals.get(body.id)
        if body.decision == "modified" and approval and approval.status == "pending":
            # An edit has to pass the same checks as the original proposal, so the human can correct it here.
            edited = body.params or {}
            problem = (check_params(approval.action, edited) if approval.kind == "action"
                       else None if len(str(edited.get("text") or "").strip()) >= 20
                       else "The update text is too short to post.")
            if problem:
                raise fail(400, "invalid_request", problem)
        payload = {"decision": body.decision, "params": body.params, "note": body.note.strip()}
        if not isinstance(human, WebHuman) or not human.resolve(body.id, payload):
            raise fail(409, "not_waiting", "That proposal is no longer waiting for a decision.")
        return {"ok": True}

    @app.post("/api/runs/{run_id}/message")
    async def message(run_id: str, body: MessageBody):
        run = run_or_404(run_id)
        if run.outcome:
            raise fail(409, "finished", "That run has already finished.")
        run.say(body.text)
        return {"ok": True}

    @app.post("/api/runs/{run_id}/stop")
    async def stop(run_id: str):
        run_or_404(run_id).stop()
        return {"ok": True}

    @app.get("/api/eval")
    def evaluation():
        path = data() / "eval" / "latest.json"
        if not path.exists():
            raise fail(404, "no_eval", "No evaluation has been run yet.")
        return load_json(path)

    @app.get("/api/{rest:path}")
    def unknown_api(rest: str):
        return JSONResponse(status_code=404, content={"detail": {"code": "not_found", "message": "That page does not exist."}})

    web = get_settings().web_dist
    if web.is_dir() and (web / "index.html").exists():
        if (web / "assets").is_dir():
            app.mount("/assets", StaticFiles(directory=web / "assets"), name="assets")

        @app.get("/{path:path}")
        def spa(path: str):
            target = (web / path).resolve()
            if path and target.is_file() and web.resolve() in target.parents:
                return FileResponse(target)
            return FileResponse(web / "index.html")

    return app


app = create_app()
