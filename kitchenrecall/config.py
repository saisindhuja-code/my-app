"""Settings, read from environment variables (or a .env file)."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")


@dataclass
class Settings:
    data_dir: Path
    hindsight_api_key: str | None
    hindsight_base_url: str
    hindsight_bank_id: str
    hindsight_self_hosted: bool
    groq_api_key: str | None
    groq_model: str
    groq_base_url: str
    clock: str = "19:00"          # the demo day's time of day; "live" uses the real clock
    demo_logins: bool = True       # show one-click demo accounts on the login page
    secure_cookies: bool = False   # set True when served over https


def load_settings() -> Settings:
    base_url = os.getenv("HINDSIGHT_BASE_URL", "https://api.hindsight.vectorize.io")
    return Settings(
        data_dir=Path(os.getenv("KITCHENRECALL_DATA_DIR", ROOT / "data")),
        hindsight_api_key=os.getenv("HINDSIGHT_API_KEY") or None,
        hindsight_base_url=base_url,
        hindsight_bank_id=os.getenv("HINDSIGHT_BANK_ID", "kitchenrecall-ravis-biryani-house"),
        # A self-hosted Hindsight (e.g. http://localhost:8888) needs no key.
        hindsight_self_hosted=os.getenv("HINDSIGHT_SELF_HOSTED", "").lower() in {"1", "true", "yes"},
        groq_api_key=os.getenv("GROQ_API_KEY") or None,
        groq_model=os.getenv("GROQ_MODEL", "qwen/qwen3.8-27b"),
        groq_base_url=os.getenv("GROQ_BASE_URL", "https://api.groq.com/openai/v1"),
        clock=os.getenv("KITCHENRECALL_CLOCK", "19:00"),
        demo_logins=os.getenv("KITCHENRECALL_DEMO_LOGINS", "1").lower() not in {"0", "false", "no"},
        secure_cookies=os.getenv("KITCHENRECALL_SECURE_COOKIES", "").lower() in {"1", "true", "yes"},
    )
