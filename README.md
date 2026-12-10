# Nightshift

A crew of five AI agents works a production incident on a simulated online shop while you stay on
call. They ask you what they cannot know, you can redirect them at any moment, and nothing in the
system changes until you approve it.

The screen is a dark service map. Each agent is a light of its own colour: where a light lands is
what that agent is working on, and a tag says what it is doing. The plan, the evidence with its
sources, and the decision waiting for you sit around the map.

## Run it

You need Docker, and an API key for one model provider (Gemini by default).

```
cp .env.example .env        # then put your key in .env
docker compose up --build
```

Open http://localhost:8000. Without a key the app still starts: live runs are switched off, and the
saved runs under "Replay a saved run" play back exactly as they happened.

The common commands are also in the `Makefile` (`make up`, `make test`, `make eval`, `make report`);
on Windows run `make` from Git Bash.

### Without Docker

```
# API (Python 3.12 or newer)
cd api
python -m venv .venv
.venv/Scripts/pip install -r requirements-dev.txt     # Linux/macOS: .venv/bin/pip
.venv/Scripts/python -m uvicorn app.main:app --port 8000

# Web (Node 22 or newer), in a second terminal
cd web
npm install
npm run dev            # http://localhost:5173, forwards /api to port 8000
```

### Model providers

Set `LLM_PROVIDER` in `.env` to `gemini`, `openai`, `anthropic` or `ollama` and fill in the matching
key. A run makes 30 to 60 model requests. Free tiers limit requests per minute and per day, so
requests are paced (`LLM_REQUESTS_PER_MINUTE`, default 12) and a second model stands in when the
first is overloaded or out of quota (`LLM_FAST_MODEL`).

## What happens in a run

1. You pick an incident and get a deliberately vague page ("checkout is failing, please look").
2. The **Commander** asks you what it needs to know, forms a theory, and writes a plan: tasks with
   owners and dependencies.
3. The **Investigator** reads logs, metrics, release history and the dependency map. The
   **Librarian** searches the runbooks and past incident write-ups. Tasks that do not depend on each
   other run at the same time.
4. Every finding is written to a shared board with the sources it rests on. A finding that cites
   nothing, or cites a source nobody fetched, is marked unverified.
5. The Commander re-reads the board whenever a task finishes or you say something, and revises the
   plan: new tasks, cancelled tasks, a different theory. Each revision is shown as its own group.
6. The **Skeptic** tries to break the leading theory using its own tool calls. No change can be
   proposed until it has.
7. The **Operator** proposes a change. The run stops at the gate until you approve, edit or reject
   it. A rejection, with your reason, goes back to the Commander as a new constraint.
8. After a fix the crew watches the system for five simulated minutes before calling it resolved,
   then the Librarian files a write-up into the knowledge base.

The crew can also stop and hand the incident to you when it runs out of safe options or budget.

## How it is built

```
web/   React + TypeScript + React Three Fiber. One screen, fed by server-sent events.
api/   FastAPI. app/engine.py is the planning loop, app/agents/crew.py the agent loop,
       app/tools.py the tools, app/world/sim.py the simulated system, app/kb.py the search.
data/  system.json (the shop), scenarios/ (six incidents), kb/ (24 documents),
       runs/ (saved traces), eval/ (the evaluation report).
```

- **Agents.** Five roles with different instructions and different tools. They never talk to each
  other directly: each reads the shared board and writes its results back to it.
- **Tools.** Sixteen tools. Read tools return a reference id (`LOG-2`, `MET-1`, `KB:rb-payments-pool#3`)
  that findings must cite. Tools can fail, and one scenario breaks the metrics tool on purpose.
- **Planning.** The plan is a graph of tasks. The engine starts every task whose dependencies are
  done, up to two at a time, and calls the Commander again when the board changes. There is no fixed
  order of steps: the Commander decides what happens next on every review.
- **Retrieval.** Documents are split at their headings. Search combines keyword scoring (BM25) with
  embedding similarity; without an embedding model it falls back to keywords alone.
- **Human in the loop.** Questions, approvals and status updates are tools that wait for a person.
  Guards in code, not in prompts, enforce the rules: no change without a Skeptic review of the
  written theory, no change to a third-party service, no change with missing or unusable
  parameters (including ones you edit at the gate), no "resolved" while one of our own services is
  unhealthy.
- **The simulated system.** Fourteen services with dependencies, metrics, logs and release history.
  Each scenario plants a fault and defines how the system responds to each possible action: some fix
  it, some only help for a few minutes, some make it worse.
- **Budgets.** A run is limited to 120 model requests, 26 tasks, 18 plan reviews and 2 questions.

## Evaluation

```
cd api
.venv/Scripts/python -m app.evalh            # all six scenarios, writes data/eval/latest.json
.venv/Scripts/python -m app.evalh no-rollback -v    # one scenario, printing the trace
.venv/Scripts/python -m app.baselines        # the two baselines, writes data/eval/baselines.json
```

A scripted human answers questions and applies a fixed approval policy, so runs are comparable. Each
scenario records whether the root cause was found, whether the right fix was applied, harmful
actions, plan revisions, tool failures survived, and how many findings carried sources.

| Scenario | What it tests |
| --- | --- |
| pool-exhaustion | The clean path: vague page, clarifying question, evidence, approval |
| no-rollback | The human forbids the obvious fix mid-run; the crew must re-plan |
| cache-conflict | An old runbook contradicts a newer write-up |
| metrics-down | The metrics tool fails for the whole run |
| red-herring | The obvious suspect is innocent |
| provider-outage | A third-party fault: nothing to fix, only to contain and communicate |

The same incidents are also given to two simpler systems for comparison: a chatbot (one model call
over the page and the six best search results) and a fixed pipeline (the same five read steps every
time, then one model call). Their recommendation is applied to a fresh copy of the system and scored
the same way.

## Tests

```
cd api
.venv/Scripts/python -m pytest -q
```

The tests run without a model: a scripted stand-in plays the agents. They cover the guards (approval
gate, Skeptic review, third-party services, the five-minute watch, unverified findings), the planner
(dependencies, parallel tasks, cancellation, re-planning around a dead task, budgets), the event
stream, the knowledge base, the API, and every scenario (it starts broken, the intended fix heals it,
wrong actions do not).

## Report

`report/Nightshift_Report.pdf` is the technical report. It is built from the evaluation data and a
saved run:

```
api/.venv/Scripts/python report/build.py     # writes report/out/report.html
```

To put a name on the cover, write it in `report/author.txt` (not committed) before building.
Open `report/out/report.html` through a local web server and print it to PDF (A4, background
graphics on). `report/print.sh` does both steps with `playwright-cli`.

## Limits

- The system is simulated. Tools read from a model of a shop, not from real infrastructure.
- Agents depend on the model's tool-calling quality; a weaker model plans worse and may hand over
  earlier.
- The knowledge base is 24 hand-written documents, so retrieval is easier than in a real company.
- One incident at a time, one person on call, no accounts.
