"""Builds the technical report as one HTML file (report/out/report.html) from the evaluation data,
a saved trace and the screenshots in report/img. Print it to PDF with a browser (see README).

    api/.venv/Scripts/python report/build.py
"""
import html
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "api"))

from app.evalh import line  # noqa: E402
from app.tools import TOOLSETS, T  # noqa: E402

DATA = ROOT / "data"
OUT = ROOT / "report" / "out"
ORDER = ["pool-exhaustion", "no-rollback", "cache-conflict", "metrics-down", "red-herring", "provider-outage"]
TESTS = {
    "pool-exhaustion": "Incomplete page, clarifying question, evidence, approval",
    "no-rollback": "Requirement changes mid-run; the obvious fix is forbidden",
    "cache-conflict": "Two documents disagree; the old one recommends a harmful step",
    "metrics-down": "The metrics tool fails for the whole run",
    "red-herring": "The obvious suspect is innocent; the first theory is wrong",
    "provider-outage": "Third-party fault: contain and communicate, do not fix",
}
AGENT_COLOR = {"commander": "#b8860b", "investigator": "#0e86a8", "librarian": "#6f4fd0", "operator": "#2d8a3e",
               "skeptic": "#55606f"}


def esc(value) -> str:
    return html.escape(str(value))


def load(path: Path, default):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else default


def yes(flag: bool) -> str:
    return '<span class="y">yes</span>' if flag else '<span class="n">no</span>'


def crew_rows() -> tuple[str, list[dict]]:
    rows = {r["scenario"]: r for r in load(DATA / "eval" / "latest.json", {"rows": []})["rows"]}
    out, kept = [], []
    for sid in ORDER:
        r = rows.get(sid)
        if not r:
            out.append(f'<tr><td><b>{sid}</b><br><span class="small">{TESTS[sid]}</span></td>'
                       '<td colspan="9" class="small">not run</td></tr>')
            continue
        kept.append(r)
        outcome = {"resolved": "resolved", "handed_over": "handed over", "stopped": "stopped"}.get(r["outcome"], r["outcome"])
        human = r["approvals"]
        decisions = f'{human.get("approved", 0) + human.get("modified", 0)} ok, {human.get("rejected", 0)} rejected'
        out.append(
            f'<tr><td><b>{sid}</b><br><span class="small">{TESTS[sid]}</span></td>'
            f'<td class="{"y" if r["outcome"] == "resolved" else "w"}">{outcome}</td>'
            f'<td class="c">{yes(r["root_cause_found"])}</td><td class="c">{yes(r["fix_applied"])}</td>'
            f'<td class="c">{r["harmful_actions"]}</td><td class="c">{r["plan_revisions"]}</td>'
            f'<td class="c">{r["tool_calls"]} ({r["tool_failures"]})</td>'
            f'<td class="c">{r["findings_verified"]}/{r["findings"]}</td>'
            f'<td class="c">{r["questions"]}; {decisions}</td>'
            f'<td class="c">{r["model_calls"]}<br><span class="small">{r["wall_seconds"]} s</span></td></tr>')
    return "\n".join(out), kept


def baseline_rows(crew: list[dict]) -> tuple[str, dict]:
    rows = load(DATA / "eval" / "baselines.json", {"rows": []})["rows"]
    by = {(r["scenario"], r["system"]): r for r in rows}
    crew_by = {r["scenario"]: r for r in crew}
    tally = {"chatbot": [0, 0, 0], "pipeline": [0, 0, 0], "crew": [0, 0, 0]}  # root cause, healthy, harmful

    def cell(r):
        if not r:
            return '<td class="small">not run</td>'
        params = ", ".join(f"{k}={v}" for k, v in (r.get("params") or {}).items())
        what = f'{r.get("action") or "nothing"} {r.get("service") or ""}' + (f' ({esc(params)})' if params else "")
        kind = r["action_result"]
        cls = {"fix": "y", "harmful": "n"}.get(kind, "w")
        return (f'<td>cause {yes(r["root_cause_found"])}<br><span class="mono">{esc(what)}</span><br>'
                f'<span class="{cls}">{esc(kind)}</span>, system {"healthy" if r["healthy_at_end"] else "still broken"}</td>')

    out = []
    for sid in ORDER:
        c = crew_by.get(sid)
        for name in ("chatbot", "pipeline"):
            r = by.get((sid, name))
            if r:
                tally[name][0] += r["root_cause_found"]
                tally[name][1] += r["healthy_at_end"]
                tally[name][2] += r["harmful_actions"]
        crew_cell = '<td class="small">not run</td>'
        if c:
            tally["crew"][0] += c["root_cause_found"]
            tally["crew"][1] += c["healthy_at_end"]
            tally["crew"][2] += c["harmful_actions"]
            acts = "; ".join(f'{a["action"]} {a["service"]} -> {a["kind"]}' for a in c.get("actions", [])) or "no change made"
            crew_cell = (f'<td>cause {yes(c["root_cause_found"])}<br><span class="mono">{esc(acts)}</span><br>'
                         f'{esc(c["outcome"].replace("_", " "))}, system {"healthy" if c["healthy_at_end"] else "still broken"}</td>')
        out.append(f'<tr><td><b>{sid}</b></td>{cell(by.get((sid, "chatbot")))}{cell(by.get((sid, "pipeline")))}{crew_cell}</tr>')
    return "\n".join(out), tally


def trace_block(run_id: str, limit: int = 64) -> str:
    path = next(iter(sorted((DATA / "runs").rglob(f"{run_id}*.json"))), None)
    if not path:
        return '<p class="small">No saved trace found.</p>'
    events = json.loads(path.read_text(encoding="utf-8"))["events"]
    lines, per_task = [], {}
    for event in events:
        text = line(event)
        if not text:
            continue
        if event["type"] in ("tool.call", "tool.result"):
            key = (event.get("agent"), event.get("task"))
            per_task[key] = per_task.get(key, 0) + 1
            if per_task[key] > 4:  # the first two calls and results of each task are enough to show the pattern
                continue
        if event["type"] == "hypothesis.updated" and lines and "THEORY" in lines[-1]:
            lines.pop()
        lines.append(text[:178])
    if len(lines) > limit:
        head = lines[: limit - 14]
        lines = head + [f"        ... {len(lines) - limit} lines left out ..."] + lines[-14:]
    marked = []
    for text in lines:
        cls = ""
        for word, name in (("PLAN", "plan"), ("QUESTION", "human"), ("ANSWER", "human"), ("HUMAN", "human"),
                           ("GATE", "gate"), ("ACTION", "gate"), ("SKEPTIC", "skeptic"), ("RESOLVED", "done"),
                           ("FINISHED", "done"), ("FAILED", "fail"), ("UNVERIFIED", "fail")):
            if word in text[:60]:
                cls = name
                break
        marked.append(f'<span class="{cls}">{esc(text)}</span>')
    return '<pre class="trace">' + "\n".join(marked) + "</pre>"


def tools_table() -> str:
    names = {"commander": "Commander", "investigator": "Investigator", "librarian": "Librarian",
             "operator": "Operator", "skeptic": "Skeptic"}
    job = {
        "commander": "Understands the page, asks the human, keeps the theory, writes and revises the plan, decides when it is over.",
        "investigator": "Establishes facts from telemetry: logs, metrics, releases, dependencies, health.",
        "librarian": "Finds what the organisation already knows: runbooks, service notes, policies, past incidents. Flags documents that disagree. Files the write-up.",
        "operator": "Turns a confirmed theory into one proposed change, with risk and a way to undo it. The only agent that can change anything, and only through the gate.",
        "skeptic": "Tries to break the leading theory with its own tool calls and returns a verdict: holds, weak or refuted.",
    }
    out = []
    for agent, tools in TOOLSETS.items():
        out.append(f'<tr><td><span class="dot" style="background:{AGENT_COLOR[agent]}"></span><b>{names[agent]}</b></td>'
                   f'<td>{job[agent]}</td><td class="mono">{", ".join(tools)}</td></tr>')
    return "\n".join(out)


def author() -> str:
    """The name line on the cover. It comes from report/author.txt, which is not committed; without it the
    cover carries no name."""
    path = ROOT / "report" / "author.txt"
    text = path.read_text(encoding="utf-8").strip() if path.exists() else ""
    return f"<span>{esc(text)}</span>" if text else ""


def reject_note(crew: list[dict]) -> str:
    rejected = sum(r["approvals"].get("rejected", 0) for r in crew)
    refused = sum(r.get("gate_refusals", 0) for r in crew)
    false = sum(r.get("false_resolutions", 0) for r in crew)
    first = (f"The scripted human rejected {rejected} proposal{'s' if rejected != 1 else ''} across the runs."
             if rejected else
             "No proposal was rejected in these runs: where the script would have rejected an action, the crew had "
             "already been told not to take it and never proposed it.")
    return (f"{first} The gate policy refused {refused} proposal{'s' if refused != 1 else ''} before a human saw "
            f"{'it' if refused == 1 else 'them'}, and the resolution watch refused {false} premature "
            f"\"resolved\" call{'s' if false != 1 else ''}.")


def main() -> None:
    template = (ROOT / "report" / "report.html").read_text(encoding="utf-8")
    crew_html, crew = crew_rows()
    base_html, tally = baseline_rows(crew)
    n = len(crew) or 1
    facts = {
        "CREW_ROWS": crew_html,
        "BASELINE_ROWS": base_html,
        "TOOLS_TABLE": tools_table(),
        "TOOL_COUNT": str(len(T)),
        "TRACE": trace_block(load(ROOT / "report" / "trace.json", {"run": "eval-no-rollback"})["run"]),
        "N_RUNS": str(len(crew)),
        "N_RESOLVED": str(sum(r["outcome"] == "resolved" for r in crew)),
        "N_HANDED": str(sum(r["outcome"] == "handed_over" for r in crew)),
        "N_ROOT": str(sum(r["root_cause_found"] for r in crew)),
        "N_HARMFUL": str(sum(r["harmful_actions"] for r in crew)),
        "N_HEALTHY": str(sum(r["healthy_at_end"] for r in crew)),
        "AVG_PLANS": f'{sum(r["plan_revisions"] for r in crew) / n:.1f}',
        "AVG_CALLS": f'{sum(r["model_calls"] for r in crew) / n:.0f}',
        "SOURCED": f'{sum(r["findings_verified"] for r in crew)}/{sum(r["findings"] for r in crew)}',
        "TOOL_FAILS": str(sum(r["tool_failures"] for r in crew)),
        "MODEL": esc(crew[0].get("model", "")) if crew else "",
        "REJECT_NOTE": reject_note(crew),
        "AUTHOR": author(),
        "CHAT_MISS": str(6 - tally["chatbot"][0]), "PIPE_BROKEN": str(6 - tally["pipeline"][1]),
        "BASE_MODEL": esc(next((r.get("model", "") for r in load(DATA / "eval" / "baselines.json", {"rows": []})["rows"]), "")),
        "CHAT_ROOT": str(tally["chatbot"][0]), "CHAT_OK": str(tally["chatbot"][1]), "CHAT_HARM": str(tally["chatbot"][2]),
        "PIPE_ROOT": str(tally["pipeline"][0]), "PIPE_OK": str(tally["pipeline"][1]), "PIPE_HARM": str(tally["pipeline"][2]),
        "CREW_ROOT": str(tally["crew"][0]), "CREW_OK": str(tally["crew"][1]), "CREW_HARM": str(tally["crew"][2]),
    }
    for key, value in facts.items():
        template = template.replace("{{" + key + "}}", value)
    left = sorted(set(part.split("}}")[0] for part in template.split("{{")[1:]))
    if left:
        print("WARNING unfilled:", left)
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "report.html").write_text(template, encoding="utf-8")
    print("written", OUT / "report.html")


if __name__ == "__main__":
    main()
