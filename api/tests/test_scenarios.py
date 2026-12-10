"""Every scenario file must be well formed and must behave the way it claims to."""
import json
import re
from pathlib import Path

import pytest

from app.world.sim import World

DATA = Path(__file__).resolve().parents[2] / "data"
SYSTEM = json.loads((DATA / "system.json").read_text(encoding="utf-8"))
SCENARIOS = sorted((DATA / "scenarios").glob("*.json"))
SERVICES = {s["id"] for s in SYSTEM["services"]}
INTERNAL = {s["id"] for s in SYSTEM["services"] if s["tier"] != "external"}
ACTIONS = {"restart", "rollback", "scale", "set_flag", "set_config", "purge_cache", "rotate_cert",
           "failover", "pause_job"}
KB_IDS = {re.search(r"^id:\s*(\S+)", p.read_text(encoding="utf-8"), re.M).group(1)
          for p in (DATA / "kb").glob("*.md")}


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


@pytest.mark.parametrize("path", SCENARIOS, ids=lambda p: p.stem)
def test_shape(path):
    sc = load(path)
    assert sc["id"] == path.stem
    for key in ("title", "page", "summary", "demonstrates", "user_facts", "faults", "logs", "deploys",
                "responses", "expected", "start_clock"):
        assert key in sc, f"missing {key}"
    fault_ids = {f["id"] for f in sc["faults"]}
    for rule in sc["responses"]:
        assert rule["when"]["action"] in ACTIONS | {"*"}
        assert rule["when"]["service"] in SERVICES | {"*"}
        assert rule.get("kind") in ("fix", "partial", "temporary", "harmful", "neutral", "blocked")
        for raw in rule.get("effect", {}).get("add", []):
            fault_ids.add(raw["id"])
        for item in rule.get("effect", {}).get("later", []):
            fault_ids.add(item["fault"]["id"])
    for rule in sc["responses"]:
        for cleared in rule.get("effect", {}).get("clear", []):
            assert cleared in fault_ids
        for line in rule.get("logs", []):
            assert line.get("service", rule["when"]["service"]) in SERVICES
    for fault in sc["faults"]:
        assert set(fault["effects"]) <= SERVICES
        for service, metrics in fault["effects"].items():
            baseline = next(s for s in SYSTEM["services"] if s["id"] == service)["baseline"]
            assert set(metrics) <= set(baseline), f"{service} has no metric {set(metrics) - set(baseline)}"
    for line in sc["logs"]:
        assert line["service"] in SERVICES
        assert line["level"] in ("DEBUG", "INFO", "WARN", "ERROR", "FATAL")
        if line.get("fault"):
            assert line["fault"] in fault_ids
    for deploy in sc["deploys"]:
        assert deploy["service"] in SERVICES
    assert sc["expected"]["root_service"] in SERVICES
    for doc in sc["expected"].get("should_cite", []):
        assert doc in KB_IDS, f"should_cite names a missing knowledge base document: {doc}"
    for fix in sc["expected"]["fix"]:
        assert fix["action"] in ACTIONS and fix["service"] in SERVICES


@pytest.mark.parametrize("path", SCENARIOS, ids=lambda p: p.stem)
def test_starts_broken_and_the_expected_fix_heals_it(path):
    sc = load(path)
    world = World(SYSTEM, sc)
    assert not world.healthy(), "the scenario should start with something visibly wrong"
    root = sc["expected"]["root_service"]
    first_fix = sc["expected"]["fix"][0]
    rule = next(r for r in sc["responses"] if r["kind"] == "fix"
                and r["when"]["action"] == first_fix["action"] and r["when"]["service"] == first_fix["service"])
    params = {k: (v["min"] if isinstance(v, dict) else v) for k, v in (rule["when"].get("params") or {}).items()}
    world.apply(first_fix["action"], first_fix["service"], params)
    world.advance(10)
    bad = [name for name, row in world.health().items() if row["status"] != "ok" and name in INTERNAL]
    assert not bad, f"still unhealthy after the expected fix: {bad}"
    assert root in SERVICES


@pytest.mark.parametrize("path", SCENARIOS, ids=lambda p: p.stem)
def test_wrong_actions_do_not_heal_it(path):
    sc = load(path)
    for rule in sc["responses"]:
        if rule["kind"] not in ("harmful", "neutral", "blocked", "temporary"):
            continue
        world = World(SYSTEM, sc)
        when = rule["when"]
        if "*" in (when["action"], when["service"]):
            continue
        params = {k: (v["min"] if isinstance(v, dict) else v) for k, v in (when.get("params") or {}).items()}
        world.apply(when["action"], when["service"], params)
        world.advance(12)
        assert not world.healthy(internal_only=True), f"{when} is marked {rule['kind']} but healed the system"


def test_telemetry_reads_back():
    sc = load(DATA / "scenarios" / "pool-exhaustion.json")
    world = World(SYSTEM, sc)
    metrics = world.metrics("payments-api", "db_pool_in_use")
    assert metrics["metrics"]["db_pool_in_use"]["now"] > 90
    logs = world.logs("payments-api", level="ERROR")
    assert any("PoolTimeoutError" in line["msg"] for line in logs["lines"])
    assert world.deploys("payments-api")["deploys"][0]["version"] == "2.14.0"
    assert world.topology("payments-api")["used_by"] == ["checkout-api"]
