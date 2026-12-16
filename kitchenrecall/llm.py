"""Groq (OpenAI-compatible) client, plus a guard that stops the AI from inventing numbers."""

from __future__ import annotations

import logging
import re
from decimal import Decimal, InvalidOperation

log = logging.getLogger(__name__)


def model_label(model: str) -> str:
    """'qwen/qwen3.8-27b' -> 'Qwen', 'openai/gpt-oss-120b' -> 'gpt-oss'."""
    if model.startswith("qwen/"):
        return "Qwen"
    if model.startswith("openai/gpt-oss"):
        return "gpt-oss"
    return model.split("/")[-1]


class LLM:
    def __init__(self, settings):
        self.enabled = bool(settings.groq_api_key)
        self.model = settings.groq_model
        self._key = settings.groq_api_key
        self._base_url = settings.groq_base_url
        self._client = None
        # Thinking models: keep their thinking short (gpt-oss) or out of the reply text (Qwen).
        self._extra: dict | None = None
        if self.model.startswith("openai/gpt-oss"):
            self._extra = {"reasoning_effort": "low"}
        elif self.model.startswith("qwen/"):
            self._extra = {"reasoning_format": "hidden"}

    @property
    def client(self):
        # The openai library takes about a second to import: load it on first use (or in the
        # background at start-up), not while a fresh server copy is starting.
        if self._client is None and self.enabled:
            from openai import AsyncOpenAI

            # One retry only: on Groq's free tier a rate limit (429) can mean a 20 s wait,
            # and in a live demo a quick built-in answer beats a long pause.
            self._client = AsyncOpenAI(api_key=self._key, base_url=self._base_url, timeout=40, max_retries=1)
        return self._client

    def status(self) -> dict:
        if self.enabled:
            return {"mode": "groq", "model": self.model, "label": model_label(self.model)}
        return {"mode": "offline", "model": None,
                "detail": "No GROQ_API_KEY: answers use built-in templates."}

    async def complete(self, messages: list[dict], tools: list[dict] | None = None,
                       temperature: float = 0.2, json_mode: bool = False, max_tokens: int = 3000):
        # The cap stops a reply that gets stuck repeating itself from running on (and using up tokens).
        kwargs: dict = {"model": self.model, "messages": messages, "temperature": temperature,
                        "max_tokens": max_tokens}
        if tools:
            kwargs["tools"] = tools
            kwargs["tool_choice"] = "auto"
        if json_mode:
            kwargs["response_format"] = {"type": "json_object"}
        if self._extra:
            kwargs["extra_body"] = self._extra
        try:
            resp = await self.client.chat.completions.create(**kwargs)
        except Exception as err:  # noqa: BLE001
            if self._extra and "reasoning" in str(err).lower():
                log.info("Model rejected %s; sending without it", self._extra)
                self._extra = None
                kwargs.pop("extra_body", None)
                resp = await self.client.chat.completions.create(**kwargs)
            else:
                raise
        msg = resp.choices[0].message
        if msg.content and "<think>" in msg.content:
            # Some models put their thinking in the reply; never show it (or check its numbers).
            msg.content = _THINK.sub("", msg.content).strip()
        return msg


_THINK = re.compile(r"<think>.*?(</think>|$)", re.S)


_NUM = re.compile(r"\d+(?:[.,]\d+)*")


def _norm(token: str) -> str | None:
    t = token.replace(",", "")
    try:
        d = Decimal(t).normalize()
    except InvalidOperation:
        return None
    return format(d, "f")


def numbers_in(text: str) -> set[str]:
    out = set()
    for m in _NUM.finditer(text):
        n = _norm(m.group())
        if n is not None:
            out.add(n)
    return out


# "15-20 orders": a range made up from two real numbers. Times (8:25-9:05) and dates (2026-05-17) are not ranges.
_RANGE = re.compile(r"(?<![\d:.\-‑–])(\d+(?:\.\d+)?)\s*[-‑–]\s*(\d+(?:\.\d+)?)(?![\d:.\-‑–])")


def _ranges(text: str) -> set[str]:
    return {f"{_norm(a)}-{_norm(b)}" for a, b in _RANGE.findall(text)}


def looks_broken(text: str, max_chars: int = 1500) -> bool:
    """True when a reply is stuck in a loop (the same 8 words 3+ times) or far too long to be a chat answer."""
    if len(text) > max_chars:
        return True
    words = re.findall(r"\w+", text.lower())
    seen: dict[tuple, int] = {}
    for i in range(len(words) - 7):
        key = tuple(words[i:i + 8])
        seen[key] = seen.get(key, 0) + 1
        if seen[key] >= 3:
            return True
    return False


def invented_numbers(output: str, allowed_text: str) -> set[str]:
    """Numbers (or number ranges) in `output` that never appear in `allowed_text`."""
    allowed = numbers_in(allowed_text)
    bad = {n for n in numbers_in(output) if n not in allowed}
    bad |= _ranges(output) - _ranges(allowed_text)
    return bad
