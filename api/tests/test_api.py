"""HTTP surface, through FastAPI's test client."""
import pytest
from fastapi.testclient import TestClient

from app.main import create_app


@pytest.fixture
def client():
    return TestClient(create_app())


def test_health(client):
    body = client.get("/api/health").json()
    assert body["status"] == "ok" and {"provider", "model", "configured"} <= set(body)


def test_system(client):
    body = client.get("/api/system").json()
    assert len(body["services"]) == 14 and "rollback" in body["actions"]


def test_scenarios_are_six_and_ordered(client):
    rows = client.get("/api/scenarios").json()
    assert len(rows) == 6
    orders = [r["order"] for r in rows]
    assert orders == sorted(orders)
    assert rows[0]["id"] == "pool-exhaustion"
    assert {"id", "title", "summary", "page", "start_clock"} <= set(rows[0])


def test_scenarios_say_where_the_fault_starts_and_what_it_has_hit(client):
    services = {s["id"] for s in client.get("/api/system").json()["services"]}
    for row in client.get("/api/scenarios").json():
        assert row["root"] in services
        # Every incident starts broken, and only unhealthy services are listed.
        assert row["hit"] and set(row["hit"]) <= services
        assert all(h["status"] in ("degraded", "failing") for h in row["hit"].values())
    pool = client.get("/api/scenarios").json()[0]
    assert pool["root"] == "payments-api" and pool["hit"]["payments-api"]["status"] == "failing"
    assert "search-api" not in pool["hit"]


def test_kb_list_and_document(client):
    listing = client.get("/api/kb").json()
    assert "rb-payments-pool" in {d["id"] for d in listing}
    doc = client.get("/api/kb/rb-payments-pool").json()
    assert doc["kind"] == "runbook" and doc["sections"]


def test_unknown_document_is_404_with_the_error_shape(client):
    response = client.get("/api/kb/not-a-doc")
    assert response.status_code == 404
    assert response.json() == {"detail": {"code": "no_document",
                                          "message": "No knowledge base document has that id."}}


@pytest.mark.parametrize("path", ["events", "trace"])
def test_unknown_run_is_404_with_the_error_shape(client, path):
    response = client.get(f"/api/runs/nope/{path}")
    assert response.status_code == 404
    detail = response.json()["detail"]
    assert detail["code"] == "no_run" and detail["message"]


@pytest.mark.parametrize("path,body", [("answer", {"id": "Q1", "text": "x"}),
                                       ("decision", {"id": "A1", "decision": "approved"}),
                                       ("message", {"text": "hi"})])
def test_unknown_run_actions_are_404(client, path, body):
    response = client.post(f"/api/runs/nope/{path}", json=body)
    assert response.status_code == 404 and response.json()["detail"]["code"] == "no_run"


def test_unknown_api_path_is_404_json(client):
    response = client.get("/api/definitely-not-here")
    assert response.status_code == 404 and response.json()["detail"]["code"] == "not_found"


def test_bad_request_body_is_400(client):
    response = client.post("/api/runs", json={})
    assert response.status_code == 400 and response.json()["detail"]["code"] == "invalid_request"


def test_starting_a_run_without_a_key_is_503(client, monkeypatch):
    monkeypatch.setenv("LLM_PROVIDER", "gemini")
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    response = client.post("/api/runs", json={"scenario": "pool-exhaustion"})
    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "no_provider"
    assert "GEMINI_API_KEY" in response.json()["detail"]["message"]
