# Run from Git Bash on Windows, or any shell on Linux/macOS. `make` on its own lists the commands.
ifeq ($(OS),Windows_NT)
BIN := .venv/Scripts
SYSPY := py -3
else
BIN := .venv/bin
SYSPY := python3
endif

.DEFAULT_GOAL := help
.PHONY: help up down logs setup test test-web check eval baselines report pdf dev-api dev-web

help:          ## list these commands
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F ':.*## ' '{printf "  make %-10s %s\n", $$1, $$2}'

up:            ## build and run the app in Docker on http://localhost:8000 (Ctrl+C stops it)
	docker compose up --build

down:          ## stop the app and remove its container (saved runs are kept)
	docker compose down

logs:          ## follow the log of the running container
	docker compose logs -f

setup:         ## install what the non-Docker commands below need (Python 3.12+, Node 22+)
	cd api && $(SYSPY) -m venv .venv && $(BIN)/python -m pip install -q -r requirements-dev.txt
	cd web && npm install

test:          ## backend tests (no model needed)
	cd api && $(BIN)/python -m pytest -q

test-web:      ## frontend tests and type-check (no model needed)
	cd web && npm test && npx tsc -b

check:         ## both test suites
check: test test-web

eval:          ## run every scenario live with the scripted human (needs a model key)
	cd api && $(BIN)/python -m app.evalh

baselines:     ## run the chatbot and fixed-pipeline baselines (needs a model key)
	cd api && $(BIN)/python -m app.baselines

report:        ## rebuild report/out/report.html from the evaluation data
	api/$(BIN)/python report/build.py

pdf:           ## print the report to report/Nightshift_Report.pdf (needs playwright-cli)
	bash report/print.sh

dev-api:       ## API with auto-reload on http://localhost:8000
	cd api && $(BIN)/python -m uvicorn app.main:app --reload --port 8000

dev-web:       ## web app on http://localhost:5173
	cd web && npm run dev
