"""Settings read from environment variables (read on every call so tests can change them)."""
import os
from dataclasses import dataclass
from pathlib import Path

# provider -> (litellm prefix, default chat model, default embedding model or None)
PROVIDERS = {
    # The lighter Gemini model leads: free keys allow the larger one only 20 requests a day,
    # and a single run needs 30 to 60.
    "gemini": ("gemini/", "gemini-3.5-flash-lite", "gemini-embedding-2"),
    "openai": ("openai/", "gpt-6-luna", "text-embedding-3-small"),
    "anthropic": ("anthropic/", "claude-sonnet-5-5", None),  # Anthropic has no embedding model
    "ollama": ("ollama_chat/", "qwen2.5:7b", "nomic-embed-text"),
}
# provider -> a quicker, lighter chat model: the stand-in when the main model is overloaded or too slow.
FAST = {"gemini": "gemini-3.1-flash-lite", "anthropic": "claude-haiku-5-5"}
KEY_VARS = {"gemini": "GEMINI_API_KEY", "openai": "OPENAI_API_KEY", "anthropic": "ANTHROPIC_API_KEY"}


@dataclass
class Settings:
    provider: str
    model: str
    embed_model: str | None
    fast_model: str | None
    data_dir: Path
    web_dist: Path
    ollama_url: str
    per_minute: int = 12  # request pacing; free provider tiers allow few requests per minute

    @property
    def api_key(self) -> str | None:
        var = KEY_VARS.get(self.provider)
        return (os.environ.get(var) or None) if var else None

    @property
    def configured(self) -> bool:
        return self.provider == "ollama" or self.api_key is not None

    @property
    def timeout(self) -> int:
        return 180 if self.provider == "ollama" else 75

    @property
    def key_var(self) -> str | None:
        return KEY_VARS.get(self.provider)


# Project root (the folder holding api/, data/ and web/), so defaults work from any working directory.
ROOT = Path(__file__).resolve().parents[2]


def load_env_file(path: Path) -> None:
    """Copy KEY=VALUE lines from a .env file into the environment (real variables win)."""
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        value = value.strip().strip('"').strip("'")
        if key.strip() and value:
            os.environ.setdefault(key.strip(), value)


# Docker Compose passes .env in itself; this covers running the API directly.
load_env_file(ROOT / ".env")


def get_settings() -> Settings:
    provider = os.environ.get("LLM_PROVIDER", "gemini").strip().lower() or "gemini"
    if provider not in PROVIDERS:
        provider = "gemini"
    _, model, embed = PROVIDERS[provider]
    model = os.environ.get("LLM_MODEL") or model
    embed = (os.environ.get("EMBED_MODEL") or embed) if embed or os.environ.get("EMBED_MODEL") else None
    fast = (os.environ.get("LLM_FAST_MODEL") or FAST.get(provider) or "").strip()
    if fast.lower() in ("", "none", "off") or fast == model:
        fast = None
    return Settings(
        provider=provider,
        model=model,
        embed_model=embed,
        fast_model=fast,
        data_dir=Path(os.environ.get("DATA_DIR") or ROOT / "data"),
        web_dist=Path(os.environ.get("WEB_DIST") or ROOT / "web" / "dist"),
        ollama_url=os.environ.get("OLLAMA_BASE_URL", "http://localhost:11434"),
        per_minute=int(os.environ.get("LLM_REQUESTS_PER_MINUTE") or 12),
    )
