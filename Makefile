# Run from Git Bash on Windows, or any shell on Linux/macOS.
PY ?= api/.venv/Scripts/python

.PHONY: up test eval baselines report dev-api dev-web

up:            ## build and run the app in Docker on http://localhost:8000
	docker compose up --build

test:          ## backend tests (no model needed)
	cd api && .venv/Scripts/python -m pytest -q

eval:          ## run every scenario live with the scripted human (needs a model key)
	cd api && .venv/Scripts/python -m app.evalh

baselines:     ## run the chatbot and fixed-pipeline baselines (needs a model key)
	cd api && .venv/Scripts/python -m app.baselines

report:        ## rebuild report/out/report.html from the evaluation data
	$(PY) report/build.py

dev-api:       ## API with auto-reload on http://localhost:8000
	cd api && .venv/Scripts/python -m uvicorn app.main:app --reload --port 8000

dev-web:       ## web app on http://localhost:5173
	cd web && npm run dev
