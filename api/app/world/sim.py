"""The simulated company system that the agents investigate and act on.

Time is counted in minutes relative to the moment the incident is paged (t = 0). Faults, log lines and
deploys carry an offset in minutes (negative means before the page). Everything is deterministic for a
given scenario and seed, so a run can be scored and repeated.
"""
import hashlib
from copy import deepcopy
from dataclasses import dataclass, field

HISTORY_MIN = 60  # how far back telemetry goes


class ToolFault(Exception):
    """Raised when the scenario says a telemetry tool is failing (timeout, bad gateway ...)."""


@dataclass
class Fault:
    id: str
    title: str
    start: float
    effects: dict  # service -> {metric: target value at full strength}
    ramp: float = 5
    recover: float = 4
    cleared_at: float | None = None
    cleared_level: float = 1.0

    def level(self, t: float) -> float:
        """How strongly the fault applies at time t, from 0 to 1."""
        if t < self.start:
            return 0.0
        rise = 1.0 if self.ramp <= 0 else min(1.0, (t - self.start) / self.ramp)
        if self.cleared_at is None or t < self.cleared_at:
            return rise
        if self.recover <= 0:
            return 0.0
        return max(0.0, self.cleared_level * (1 - (t - self.cleared_at) / self.recover))


def _noise(*parts) -> float:
    """Repeatable pseudo-random number in -1..1 from the given parts."""
    digest = hashlib.sha1("|".join(str(p) for p in parts).encode()).digest()
    return int.from_bytes(digest[:4], "big") / 0xFFFFFFFF * 2 - 1


def _clock(start_clock: str, t: float) -> str:
    hours, minutes = (int(x) for x in start_clock.split(":"))
    total = hours * 60 + minutes + t
    whole = int(total // 1)
    seconds = int(round((total - whole) * 60)) % 60
    return f"{(whole // 60) % 24:02d}:{whole % 60:02d}:{seconds:02d}"


@dataclass
class World:
    system: dict
    scenario: dict
    seed: int = 7
    now: float = 0.0
    faults: list = field(default_factory=list)
    services: dict = field(default_factory=dict)
    action_log: list = field(default_factory=list)
    status_updates: list = field(default_factory=list)
    extra_logs: list = field(default_factory=list)
    scheduled: list = field(default_factory=list)  # [(at, fault dict)] relapses waiting to happen
    tool_calls: dict = field(default_factory=dict)

    def __post_init__(self):
        self.services = {s["id"]: deepcopy(s) for s in self.system["services"]}
        for service, patch in (self.scenario.get("service_overrides") or {}).items():
            for key, value in patch.items():
                if isinstance(value, dict) and isinstance(self.services[service].get(key), dict):
                    self.services[service][key].update(value)
                else:
                    self.services[service][key] = value
        self.faults = [self._fault(f) for f in self.scenario.get("faults", [])]
        self.start_clock = self.scenario.get("start_clock", "02:14")

    @staticmethod
    def _fault(raw: dict, start: float | None = None) -> Fault:
        return Fault(id=raw["id"], title=raw.get("title", raw["id"]),
                     start=raw.get("start", 0) if start is None else start,
                     effects=raw.get("effects", {}), ramp=raw.get("ramp", 5), recover=raw.get("recover", 4))

    # ---- time ----------------------------------------------------------------------------------

    def clock(self, t: float | None = None) -> str:
        return _clock(self.start_clock, self.now if t is None else t)

    def advance(self, minutes: float) -> None:
        self.now += minutes
        due = [item for item in self.scheduled if item[0] <= self.now]
        self.scheduled = [item for item in self.scheduled if item[0] > self.now]
        for at, raw in due:
            self.faults.append(self._fault(raw, start=at))

    # ---- telemetry -----------------------------------------------------------------------------

    def value(self, service: str, metric: str, t: float | None = None) -> float:
        t = self.now if t is None else t
        base = float(self.services[service]["baseline"].get(metric, 0))
        value = base
        for fault in self.faults:
            target = fault.effects.get(service, {}).get(metric)
            if target is None:
                continue
            candidate = base + (float(target) - base) * fault.level(t)
            if abs(candidate - base) > abs(value - base):
                value = candidate
        wobble = 0.04 if metric not in ("error_rate",) else 0.08
        value += (abs(value) * wobble + 0.02) * _noise(self.seed, service, metric, int(t))
        return round(max(0.0, value), 2)

    def severity(self, service: str, t: float | None = None) -> float:
        """0 (healthy) to 1 (failing hard), from error rate and latency against the baseline."""
        base = self.services[service]["baseline"]
        err = self.value(service, "error_rate", t)
        lat = self.value(service, "latency_p95", t)
        base_lat = max(float(base.get("latency_p95", 1)), 1)
        err_part = max(0.0, (err - 1.0) / 14.0)
        lat_part = max(0.0, (lat / base_lat - 1.4) / 6.0)
        return round(min(1.0, max(err_part, lat_part)), 3)

    @staticmethod
    def status_of(severity: float) -> str:
        if severity >= 0.45:
            return "failing"
        if severity >= 0.12:
            return "degraded"
        return "ok"

    def health(self, service: str | None = None) -> dict:
        names = [service] if service else list(self.services)
        out = {}
        for name in names:
            sev = self.severity(name)
            svc = self.services[name]
            out[name] = {"status": self.status_of(sev), "severity": sev,
                         "error_rate": self.value(name, "error_rate"),
                         "latency_p95": self.value(name, "latency_p95"),
                         "version": svc["version"], "replicas": svc["replicas"]}
        return out

    def healthy(self, internal_only: bool = False) -> bool:
        """True when nothing is degraded. internal_only ignores third parties we cannot change."""
        return not self.unhealthy(internal_only)

    def unhealthy(self, internal_only: bool = False) -> list[str]:
        return [name for name, row in self.health().items() if row["status"] != "ok"
                and not (internal_only and self.services[name]["tier"] == "external")]

    def history(self, minutes: int = 40) -> dict:
        """Severity per service for each of the last `minutes` minutes (oldest first)."""
        return {name: [self.severity(name, self.now - back) for back in range(minutes - 1, -1, -1)]
                for name in self.services}

    def snapshot(self) -> dict:
        return {"clock": self.clock(), "minute": round(self.now, 1), "services": self.health(),
                "history": self.history()}

    def _check_tool(self, tool: str, service: str | None) -> None:
        count = self.tool_calls.get(tool, 0) + 1
        self.tool_calls[tool] = count
        for rule in self.scenario.get("tool_faults", []):
            if rule["tool"] != tool:
                continue
            if rule.get("service") and rule["service"] != service:
                continue
            limit = rule.get("times")
            seen_key = f"{tool}:{rule.get('service', '*')}:hits"
            hits = self.tool_calls.get(seen_key, 0)
            if limit is not None and hits >= limit:
                continue
            self.tool_calls[seen_key] = hits + 1
            raise ToolFault(rule.get("message", f"{tool} timed out after 10s"))

    def metrics(self, service: str, metric: str | None = None, minutes: int = 30) -> dict:
        self._check_tool("query_metrics", service)
        minutes = max(5, min(int(minutes), HISTORY_MIN))
        base = self.services[service]["baseline"]
        names = [metric] if metric else list(base)
        unknown = [n for n in names if n not in base]
        if unknown:
            raise ValueError(f"{service} has no metric named {unknown[0]}. Available: {', '.join(base)}")
        out = {}
        for name in names:
            series = [(self.now - back, self.value(service, name, self.now - back))
                      for back in range(minutes, -1, -1)]
            values = [v for _, v in series]
            baseline = float(base[name])
            changed_at = None
            for t, v in series:
                if abs(v - baseline) > max(abs(baseline) * 0.5, 1.5):
                    changed_at = self.clock(t)
                    break
            out[name] = {"now": values[-1], "baseline": baseline, "min": min(values), "max": max(values),
                         "left_baseline_at": changed_at,
                         "samples": [{"at": self.clock(t)[:5], "value": v} for t, v in series[::5]]}
        return {"service": service, "window_min": minutes, "as_of": self.clock(), "metrics": out}

    def logs(self, service: str, level: str | None = None, contains: str | None = None,
             minutes: int = 30, limit: int = 25) -> dict:
        self._check_tool("query_logs", service)
        minutes = max(1, min(int(minutes), HISTORY_MIN))
        since = self.now - minutes
        faults = {f.id: f for f in self.faults}
        lines = []
        for entry in list(self.scenario.get("logs", [])) + self.extra_logs:
            if entry["service"] != service:
                continue
            fault = faults.get(entry.get("fault")) if entry.get("fault") else None
            if entry.get("fault") and fault is None:
                continue
            times = [entry["at"]]
            if entry.get("every"):
                t = entry["at"]
                while t + entry["every"] <= self.now and len(times) < 400:
                    t += entry["every"]
                    times.append(t)
            for t in times:
                if t > self.now or t < since:
                    continue
                if fault and (t < fault.start or (fault.cleared_at is not None and t > fault.cleared_at)):
                    continue
                lines.append((t, entry["level"], entry["msg"]))
        noise = self.system.get("noise_logs", [])
        for minute in range(int(since), int(self.now) + 1):
            if noise and _noise(self.seed, service, "log", minute) > 0.3:
                pick = noise[int(abs(_noise(self.seed, service, "pick", minute)) * len(noise)) % len(noise)]
                lines.append((minute + 0.4, pick["level"], pick["msg"]))
        if level:
            wanted = level.upper()
            order = ["DEBUG", "INFO", "WARN", "ERROR", "FATAL"]
            floor = order.index(wanted) if wanted in order else 0
            lines = [row for row in lines if order.index(row[1]) >= floor]
        if contains:
            needle = contains.lower()
            lines = [row for row in lines if needle in row[2].lower()]
        lines.sort(key=lambda row: -row[0])
        counts = {}
        for _, lvl, _ in lines:
            counts[lvl] = counts.get(lvl, 0) + 1
        limit = max(1, min(int(limit), 60))
        return {"service": service, "window_min": minutes, "as_of": self.clock(), "matched": len(lines),
                "by_level": counts,
                "lines": [{"at": self.clock(t), "level": lvl, "msg": msg} for t, lvl, msg in lines[:limit]]}

    def deploys(self, service: str | None = None) -> dict:
        self._check_tool("get_deploy_history", service)
        rows = [d for d in self.scenario.get("deploys", []) if d["at"] <= self.now
                and (service is None or d["service"] == service)]
        rows.sort(key=lambda d: -d["at"])
        return {"service": service or "all", "as_of": self.clock(), "deploys": [
            {**{k: v for k, v in d.items() if k != "at"}, "at": self.clock(d["at"])[:5],
             "minutes_before_page": round(-d["at"])} for d in rows]}

    def topology(self, service: str) -> dict:
        svc = self.services[service]
        return {"service": service, "label": svc["label"], "about": svc["about"], "team": svc["team"],
                "kind": svc["kind"], "version": svc["version"], "previous_version": svc["previous_version"],
                "replicas": svc["replicas"], "config": svc["config"], "flags": svc["flags"],
                "depends_on": svc["depends_on"],
                "used_by": [s["id"] for s in self.services.values() if service in s["depends_on"]]}

    # ---- actions -------------------------------------------------------------------------------

    @staticmethod
    def _matches(when: dict, action: str, service: str, params: dict) -> bool:
        if when.get("action") not in (action, "*") or when.get("service") not in (service, "*"):
            return False
        for key, want in (when.get("params") or {}).items():
            got = params.get(key)
            if isinstance(want, dict):
                try:
                    number = float(str(got))
                except ValueError:
                    return False
                if "min" in want and number < want["min"]:
                    return False
                if "max" in want and number > want["max"]:
                    return False
            elif want != "*" and str(got).lower() != str(want).lower():
                return False
        return True

    def apply(self, action: str, service: str, params: dict | None = None) -> dict:
        """Carry out a change to the system and report what happened."""
        params = params or {}
        if service not in self.services:
            raise ValueError(f"unknown service {service}")
        svc = self.services[service]
        rule = next((r for r in self.scenario.get("responses", [])
                     if self._matches(r["when"], action, service, params)), None)
        kind = rule.get("kind", "neutral") if rule else "neutral"
        before = self.health(service)[service]
        if kind != "blocked":
            if action == "rollback":
                svc["version"], svc["previous_version"] = svc["previous_version"], svc["version"]
            elif action == "scale" and params.get("replicas") is not None:
                svc["replicas"] = int(params["replicas"])
            elif action == "set_flag" and params.get("flag"):
                svc["flags"][params["flag"]] = params.get("value")
            elif action == "set_config" and params.get("key"):
                svc["config"][params["key"]] = params.get("value")
        effect = (rule or {}).get("effect", {})
        for fault in self.faults:
            if fault.id in effect.get("clear", []) and fault.cleared_at is None:
                fault.cleared_level = fault.level(self.now)
                fault.cleared_at = self.now
        for raw in effect.get("add", []):
            self.faults.append(self._fault(raw, start=self.now))
        for item in effect.get("later", []):
            self.scheduled.append((self.now + item["after"], item["fault"]))
        for line in (rule or {}).get("logs", []):
            self.extra_logs.append({"at": self.now + line.get("after", 0.2), "service": line.get("service", service),
                                    "level": line["level"], "msg": line["msg"], "every": line.get("every"),
                                    "fault": line.get("fault")})
        self.advance((rule or {}).get("takes_min", 3))
        after = self.health(service)[service]
        message = (rule or {}).get("result") or (
            f"{action} on {service} completed. No change in the symptoms was observed.")
        self.action_log.append({"action": action, "service": service, "params": params, "kind": kind,
                                "at": self.clock(), "minute": round(self.now, 1)})
        return {"action": action, "service": service, "params": params,
                "accepted": kind != "blocked", "message": message,
                "before": {"status": before["status"], "error_rate": before["error_rate"],
                           "latency_p95": before["latency_p95"]},
                "after": {"status": after["status"], "error_rate": after["error_rate"],
                          "latency_p95": after["latency_p95"]},
                "note": "Symptoms can take a few minutes to settle. Check health again before concluding."}

    def post_status(self, audience: str, text: str) -> dict:
        self.status_updates.append({"at": self.clock(), "audience": audience, "text": text})
        return {"posted": True, "audience": audience, "at": self.clock()}
