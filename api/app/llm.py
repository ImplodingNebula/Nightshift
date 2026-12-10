"""The only file that talks to a model provider (through LiteLLM).

`chat` sends a conversation plus the tools the model may call and returns what the model chose to do.
Tests replace the provider with `set_backend`, so the agents and the planner run with no network.
"""
import asyncio
import json
import logging
import re
import time
from dataclasses import dataclass, field
from typing import Awaitable, Callable

from .config import PROVIDERS, Settings, get_settings

log = logging.getLogger("nightshift")


class ModelError(Exception):
    """A model call failed in a way the crew cannot work around. `message` is safe to show."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass
class Reply:
    message: dict  # the assistant turn, to be appended to the conversation unchanged
    text: str = ""
    calls: list = field(default_factory=list)  # [{"id", "name", "args"}]
    model: str = ""
    ms: int = 0
    tokens_in: int = 0
    tokens_out: int = 0


Backend = Callable[[list, list | None, bool], Awaitable[Reply]]
_backend: Backend | None = None


def set_backend(backend: Backend | None) -> None:
    """Swap the provider for a stand-in (tests, offline evaluation). None restores the real one."""
    global _backend
    _backend = backend


def _litellm():
    import litellm  # imported lazily so the app starts fast and tests never need it

    litellm.suppress_debug_info = True
    # Newer models refuse some settings (for example a fixed temperature). Drop what a model does
    # not accept instead of failing the whole request.
    litellm.drop_params = True
    return litellm


def _model_name(s: Settings, model: str) -> str:
    prefix = PROVIDERS[s.provider][0]
    return model if model.startswith(prefix) else prefix + model


def _auth(s: Settings) -> dict:
    if s.provider == "ollama":
        return {"api_base": s.ollama_url}
    return {"api_key": s.api_key}


# HTTP statuses that mean "the provider is struggling", not "the request is wrong".
BUSY_STATUS = {429, 500, 502, 503, 504, 529}
BUSY_NAMES = ("Timeout", "ServiceUnavailable", "RateLimit", "InternalServer", "Overloaded")


def is_busy(exc: Exception) -> bool:
    """True when trying again, or another model, could still answer."""
    name = type(exc).__name__
    return getattr(exc, "status_code", None) in BUSY_STATUS or any(part in name for part in BUSY_NAMES)


def parse_args(raw) -> dict:
    """Tool arguments arrive as JSON text; a model occasionally sends something malformed."""
    if isinstance(raw, dict):
        return raw
    try:
        value = json.loads(raw or "{}")
        return value if isinstance(value, dict) else {}
    except ValueError:
        return {}


async def _ask(litellm, s: Settings, model: str, messages: list, tools: list | None, force_tool: bool) -> Reply:
    kwargs = dict(model=_model_name(s, model), messages=messages, temperature=0.3,
                  timeout=s.timeout, **_auth(s))
    if tools:
        kwargs["tools"] = tools
        kwargs["tool_choice"] = "required" if force_tool else "auto"
    started = time.monotonic()
    reply = await litellm.acompletion(**kwargs)
    message = reply.choices[0].message
    raw = message.model_dump(exclude_none=True) if hasattr(message, "model_dump") else dict(message)
    raw.setdefault("role", "assistant")
    if raw.get("content") is None:
        raw["content"] = ""
    calls = [{"id": call.id, "name": call.function.name, "args": parse_args(call.function.arguments)}
             for call in (message.tool_calls or [])]
    usage = getattr(reply, "usage", None)
    return Reply(message=raw, text=message.content or "", calls=calls, model=model,
                 ms=int((time.monotonic() - started) * 1000),
                 tokens_in=getattr(usage, "prompt_tokens", 0) or 0,
                 tokens_out=getattr(usage, "completion_tokens", 0) or 0)


class Pace:
    """Keeps requests under the provider's per-minute limit by spacing them out."""

    def __init__(self):
        self.next_slot = 0.0
        self.lock = asyncio.Lock()

    async def wait(self, per_minute: int) -> None:
        async with self.lock:
            now = time.monotonic()
            start = max(now, self.next_slot)
            self.next_slot = start + 60.0 / max(per_minute, 1)
        if start > now:
            await asyncio.sleep(start - now)


_pace = Pace()
_spent: set[str] = set()  # models whose daily quota is used up; skipped until the process restarts


def retry_delay(exc: Exception) -> float | None:
    """Seconds the provider asked us to wait, when its error says so."""
    match = re.search(r"retry in ([0-9.]+)s", str(exc))
    return float(match.group(1)) if match else None


def daily_quota(exc: Exception) -> bool:
    text = str(exc)
    return "PerDay" in text or "per day" in text


async def chat(messages: list, tools: list | None = None, force_tool: bool = False) -> Reply:
    """One model turn. Paces requests, waits out a per-minute limit, and asks the stand-in model when
    the main one is overloaded or has used its daily quota."""
    if _backend is not None:
        return await _backend(messages, tools, force_tool)
    s = get_settings()
    if not s.configured:
        raise ModelError("no_provider", f"No model provider is configured. Add {s.key_var} to .env, or replay a saved run.")
    litellm = _litellm()
    busy: Exception | None = None
    waits = (4, 10, 20, 30, 45)
    for attempt in range(len(waits) + 1):
        # The main model first; from the third attempt on, alternate with the stand-in if it has quota.
        options = [m for m in (s.model, s.fast_model) if m and m not in _spent]
        if not options:
            break
        model = options[attempt % len(options)] if attempt >= 2 else options[0]
        await _pace.wait(s.per_minute)
        try:
            return await _ask(litellm, s, model, messages, tools, force_tool)
        except Exception as exc:  # LiteLLM raises many provider-specific types
            if not is_busy(exc):
                raise explain(exc, s) from exc
            if daily_quota(exc):
                _spent.add(model)
                log.warning("%s has used its daily quota; not asking it again", model)
                continue
            busy = exc
            if attempt < len(waits):
                pause = min(retry_delay(exc) or waits[attempt], 60)
                log.warning("%s is busy (%s), waiting %.0fs", model, type(exc).__name__, pause)
                await asyncio.sleep(pause)
    if busy is None:
        raise ModelError("quota", "Every configured model has used its daily quota. Try tomorrow, switch LLM_MODEL in .env, or replay a saved run.")
    raise explain(busy, s)


def explain(exc: Exception, s: Settings) -> ModelError:
    """Turn a provider error into one plain sentence a person can act on."""
    name = type(exc).__name__
    status = getattr(exc, "status_code", None)
    if "Authentication" in name or "PermissionDenied" in name:
        return ModelError("bad_key", f"The provider rejected the API key. Check {s.key_var or 'the key'} in .env.")
    if "RateLimit" in name:
        if daily_quota(exc):
            return ModelError("quota", "The model's daily quota is used up. Try tomorrow, switch LLM_MODEL in .env, or replay a saved run.")
        return ModelError("rate_limited", "The provider is rate limiting requests. Wait a minute and try again.")
    if "Timeout" in name:
        return ModelError("timeout", "The model took too long to answer. Try again.")
    if s.provider != "ollama" and ("ServiceUnavailable" in name or "Overloaded" in name or status in (503, 529)):
        return ModelError("busy", "The model is overloaded at the provider right now. Wait a minute and try again.")
    if "Connection" in name or "ServiceUnavailable" in name:
        where = f"Ollama at {s.ollama_url}" if s.provider == "ollama" else "the model provider"
        return ModelError("unreachable", f"Could not reach {where}. Check the connection, or replay a saved run.")
    log.warning("model call failed: %s: %s", name, exc)
    return ModelError("model_error", f"The model provider returned an error ({name}).")


def embed(texts: list[str]) -> list[list[float]]:
    """Embeddings from the active provider. Raises on any problem (the caller falls back)."""
    s = get_settings()
    if not s.embed_model or not s.configured:
        raise RuntimeError("this provider has no embeddings available")
    prefix = "ollama/" if s.provider == "ollama" else PROVIDERS[s.provider][0]
    model = s.embed_model if s.embed_model.startswith(prefix) else prefix + s.embed_model
    out = []
    for start in range(0, len(texts), 90):  # providers cap how many texts one request may carry
        reply = _litellm().embedding(model=model, input=texts[start:start + 90], timeout=s.timeout, **_auth(s))
        out += [row["embedding"] for row in reply.data]
    return out


def embeddings_available() -> bool:
    s = get_settings()
    return _backend is None and bool(s.embed_model) and s.configured
