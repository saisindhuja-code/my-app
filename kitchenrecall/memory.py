"""Kitchen memory: Hindsight Cloud, with a local file as a mirror and offline fallback.

Every kitchen message becomes a MemoryEvent: the words as sent, a one-line
English summary, and a few structured details (which supplier, how many
orders were lost, ...). Hindsight stores the event with those details as
metadata, so the app can:

- recall:  find memories by meaning ("why do we run out of chicken?")
- reflect: ask Hindsight to reason over everything it remembers
- list:    pull every event of a period back out, exactly, for the numbers

Without HINDSIGHT_API_KEY the app runs on the local file only, so the team
can develop offline. The demo should always run with Hindsight.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from dataclasses import dataclass, field
from datetime import date, datetime
from pathlib import Path

from . import catalog

log = logging.getLogger(__name__)

TAG_ALL = "kitchenrecall"

RETAIN_MISSION = (
    "This bank is the kitchen memory of Ravi's Biryani House, a 40-seat restaurant in "
    "Bengaluru. Messages come from the owner and kitchen staff, often in Hinglish. Keep "
    "what matters for ordering stock: items running out and orders lost, food thrown away, "
    "supplier problems (late, short weight, bad quality), price changes, busy nights "
    "(cricket matches, rain, festivals) and the owner's rules about suppliers."
)

REFLECT_MISSION = (
    "You are KitchenRecall, the restaurant's kitchen memory. Answer for a busy restaurant "
    "owner in short, plain sentences. Point to dates of past events as evidence. Never "
    "invent numbers that are not in the memories."
)


@dataclass
class MemoryEvent:
    """One thing that happened in the kitchen, as someone reported it."""

    event_id: str
    day: date
    kind: str  # stockout, waste, late_delivery, short_weight, event_demand, price_change, rule, note
    note: str  # the message exactly as sent
    summary: str  # one plain English line
    author: str = ""
    time: str = ""  # HH:MM the message was sent
    data: dict[str, str] = field(default_factory=dict)

    @property
    def weekday(self) -> str:
        return catalog.WEEKDAYS[self.day.weekday()]

    def metadata(self) -> dict[str, str]:
        md = {
            "event_id": self.event_id,
            "kind": self.kind,
            "date": self.day.isoformat(),
            "weekday": self.weekday,
            "author": self.author,
            "time": self.time,
            "note": self.note,
            "summary": self.summary,
        }
        md.update({k: str(v) for k, v in self.data.items()})
        return md

    @classmethod
    def from_metadata(cls, md: dict | None) -> "MemoryEvent | None":
        if not md or "event_id" not in md or "date" not in md:
            return None
        base = {"event_id", "kind", "date", "weekday", "author", "time", "note", "summary"}
        try:
            day = date.fromisoformat(str(md["date"]))
        except ValueError:
            return None
        data = {k: str(v) for k, v in md.items() if k not in base}
        if str(md.get("kind")) == "rule" and md.get("weekday"):
            # A rule's own day ("not Royal on Fridays") is saved under 'weekday', where it replaces the
            # weekday the rule was given on. Without this, a reloaded rule would apply to every day.
            data["weekday"] = str(md["weekday"])
        return cls(
            event_id=str(md["event_id"]),
            day=day,
            kind=str(md.get("kind", "note")),
            note=str(md.get("note", "")),
            summary=str(md.get("summary", "")),
            author=str(md.get("author", "")),
            time=str(md.get("time", "")),
            data=data,
        )

    def content(self) -> str:
        """The text Hindsight reads when it stores this memory."""
        who = f"{self.author} said" if self.author else "Kitchen note"
        when = f"{catalog.WEEKDAY_NAMES[self.day.weekday()]} {self.day.isoformat()}"
        if self.time:
            when += f" at {self.time}"
        return f'On {when}, {who}: "{self.note}" Meaning: {self.summary}'

    def timestamp(self) -> str:
        hh, mm = (self.time or "12:00").split(":")
        return datetime(self.day.year, self.day.month, self.day.day, int(hh), int(mm)).isoformat()

    def to_dict(self) -> dict:
        return self.metadata()

    def num(self, key: str, default: float = 0.0) -> float:
        try:
            return float(self.data.get(key, default))
        except (TypeError, ValueError):
            return default


@dataclass
class MemoryHit:
    text: str
    day: date | None
    event: MemoryEvent | None = None
    source: str = "local"

    def to_dict(self) -> dict:
        return {
            "text": self.text,
            "date": self.day.isoformat() if self.day else None,
            "day_label": catalog.fmt_day(self.day) if self.day else None,
            "kind": self.event.kind if self.event else None,
            "note": self.event.note if self.event else None,
            "author": self.event.author if self.event else None,
            "source": self.source,
        }


def _visible(event: MemoryEvent, as_of: date | None) -> bool:
    return as_of is None or event.day <= as_of


def _week_tags(as_of: date) -> list[str]:
    last = catalog.week_of(as_of)
    return [f"week-{w:02d}" for w in range(1, last + 1)]


# Words people use in kitchen messages, mapped to the words in summaries.
_SYNONYMS = {
    "khatam": "ran out", "finish": "ran out", "finished": "ran out", "stockout": "ran out",
    "kharab": "spoiled", "phenk": "thrown away", "waste": "thrown away", "wasted": "thrown away",
    "der": "late", "late": "late", "kam": "short", "short": "short",
    "match": "ipl match", "ipl": "ipl match", "baarish": "rain", "barish": "rain",
    "rate": "price", "mehnga": "price", "price": "price",
    "kyun": "", "kyu": "",
}


def _tokens(text: str) -> set[str]:
    words = re.findall(r"[a-zA-Z]+", text.lower())
    out: set[str] = set()
    for w in words:
        if w in catalog.INGREDIENT_ALIASES:
            out.add(catalog.INGREDIENT_ALIASES[w])
        if w in _SYNONYMS:
            out.update(_SYNONYMS[w].split())
        if len(w) >= 3:
            out.add(w)
    return out


class LocalMemory:
    """Memory kept in a JSON file. Used offline, and as Hindsight's mirror."""

    mode = "local"

    def __init__(self, path: Path):
        self.path = path
        self._events: dict[str, MemoryEvent] = {}
        self._load()

    def _load(self) -> None:
        if self.path.exists():
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            for md in raw:
                ev = MemoryEvent.from_metadata(md)
                if ev:
                    self._events[ev.event_id] = ev

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        data = [e.metadata() for e in sorted(self._events.values(), key=lambda e: (e.day, e.time))]
        self.path.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")

    async def setup(self) -> None:
        return None

    def status(self) -> dict:
        return {"mode": "local", "ok": True, "detail": "Offline memory (local file). Set HINDSIGHT_API_KEY to use Hindsight."}

    async def reset(self) -> None:
        self._events = {}
        self._save()

    async def retain(self, events: list[MemoryEvent]) -> None:
        for ev in events:
            self._events[ev.event_id] = ev
        self._save()

    async def list_events(self, as_of: date | None = None, kinds: set[str] | None = None) -> list[MemoryEvent]:
        out = [e for e in self._events.values() if _visible(e, as_of) and (not kinds or e.kind in kinds)]
        return sorted(out, key=lambda e: (e.day, e.time))

    async def recall(self, query: str, as_of: date | None = None, limit: int = 6) -> list[MemoryHit]:
        q = _tokens(query)
        scored = []
        for ev in self._events.values():
            if not _visible(ev, as_of):
                continue
            words = _tokens(" ".join([ev.note, ev.summary, ev.kind.replace("_", " ")] + list(ev.data.values())))
            score = len(q & words)
            if score:
                scored.append((score, ev.day, ev))
        scored.sort(key=lambda t: (t[0], t[1]), reverse=True)
        return [MemoryHit(text=ev.summary, day=ev.day, event=ev, source="local") for _, _, ev in scored[:limit]]

    async def reflect(self, question: str, as_of: date | None = None) -> str | None:
        return None  # only Hindsight can reflect; the app falls back to its own lessons

    async def count(self, as_of: date | None = None) -> int:
        return len([e for e in self._events.values() if _visible(e, as_of)])


class HindsightMemory:
    """Hindsight Cloud (or a self-hosted Hindsight), mirrored to a local file."""

    mode = "hindsight"

    def __init__(self, base_url: str, api_key: str | None, bank_id: str, mirror: LocalMemory, client=None):
        self._base_url = base_url
        self._api_key = api_key
        self._client = client
        self.bank_id = bank_id
        self.mirror = mirror
        self._ok = True
        self._detail = f"Hindsight memory bank '{bank_id}'"
        self._list_cache: dict[str, list[MemoryEvent] | asyncio.Future] = {}
        self._metadata_supported: bool | None = None
        self._live = True          # False while connecting in the background: lists come from the mirror
        self.connecting: asyncio.Task | None = None

    @property
    def client(self):
        # The Hindsight library takes seconds to import, so it is loaded on first use (see connect).
        if self._client is None:
            from hindsight_client import Hindsight

            self._client = Hindsight(base_url=self._base_url, api_key=self._api_key, user_agent="kitchenrecall/0.1")
        return self._client

    def status(self) -> dict:
        return {"mode": "hindsight", "ok": self._ok, "detail": self._detail}

    def _fail(self, what: str, err: Exception) -> None:
        self._ok = False
        self._detail = f"Hindsight {what} failed: {err}. Using the local mirror."
        log.warning(self._detail)

    async def setup(self) -> None:
        try:
            await self.client.acreate_bank(
                bank_id=self.bank_id,
                retain_mission=RETAIN_MISSION,
                reflect_mission=REFLECT_MISSION,
            )
            self._ok = True
        except Exception as err:  # noqa: BLE001 - surface any client error in the UI
            self._fail("setup", err)

    async def _bank_size(self) -> tuple[int | None, Exception | None]:
        """How many of this restaurant's memories the bank holds (None when it can't be checked)."""
        try:
            page = await self.client.alist_memories(bank_id=self.bank_id, limit=1, offset=0,
                                                    tags=[TAG_ALL], tags_match="any_strict")
            return page.total, None
        except Exception as err:  # noqa: BLE001
            return None, err

    def connect_in_background(self, demo_events: list[MemoryEvent]) -> asyncio.Task:
        """Start without waiting for Hindsight: until connect() finishes, lists come from the local
        mirror (which holds the same demo memories), so a fresh server copy answers at once."""
        self._live = False
        self.connecting = asyncio.get_running_loop().create_task(self.connect(demo_events))
        return self.connecting

    async def connect(self, demo_events: list[MemoryEvent]) -> None:
        """Load the library, make sure the bank exists and holds the demo's memories (only an empty
        bank is filled; a bank we can't see is never wiped), then read it once."""
        try:
            await asyncio.to_thread(lambda: self.client)   # slow import, off the event loop
            size, err = await self._bank_size()
            if size is None:               # no bank yet, or Hindsight unreachable
                await self.setup()         # creates the bank, or marks Hindsight as down
                size, err = await self._bank_size() if self._ok else (None, err)
            if size == 0:
                await self._send(demo_events)
            elif size is None:
                self._fail("connect", err)
        finally:
            self._live = True
            self._list_cache.clear()
        await self.list_events(None)       # read the bank now, so no page has to wait for it

    async def reset(self) -> None:
        self._list_cache.clear()
        await self.mirror.reset()
        try:
            await self.client.banks.delete_bank(self.bank_id)
        except Exception as err:  # noqa: BLE001
            log.info("delete_bank: %s", err)
        await self.setup()

    async def retain(self, events: list[MemoryEvent], batch_size: int = 20) -> None:
        self._list_cache.clear()
        await self.mirror.retain(events)
        await self._send(events, batch_size)

    async def _send(self, events: list[MemoryEvent], batch_size: int = 20) -> None:
        """Send events to Hindsight only (the mirror is written by retain)."""
        for i in range(0, len(events), batch_size):
            chunk = events[i:i + batch_size]
            items = [
                {
                    "content": ev.content(),
                    "timestamp": ev.timestamp(),
                    "context": "Kitchen message at Ravi's Biryani House",
                    "metadata": ev.metadata(),
                    "tags": [TAG_ALL, catalog.week_tag(ev.day), f"kind-{ev.kind}"],
                    "document_id": ev.event_id,
                }
                for ev in chunk
            ]
            try:
                await self.client.aretain_batch(bank_id=self.bank_id, items=items)
            except Exception as err:  # noqa: BLE001
                self._fail("retain", err)
                return

    def _tag_filter(self, as_of: date | None) -> dict:
        if as_of is None or as_of >= catalog.DEMO_TODAY:
            return {"tags": [TAG_ALL], "tags_match": "any_strict"}
        tags = _week_tags(as_of)
        return {"tags": tags or ["week-00"], "tags_match": "any_strict"}

    async def list_events(self, as_of: date | None = None, kinds: set[str] | None = None) -> list[MemoryEvent]:
        key = as_of.isoformat() if as_of else "live"
        found = self._list_cache.get(key)
        if found is None:
            # Requests arriving together share one read of the bank.
            found = self._list_cache[key] = asyncio.ensure_future(self._list_from_hindsight(as_of))
        if isinstance(found, asyncio.Future):
            events = await found
            if self._list_cache.get(key) is found:
                self._list_cache[key] = events
        else:
            events = found
        return [e for e in events if not kinds or e.kind in kinds]

    async def _list_from_hindsight(self, as_of: date | None) -> list[MemoryEvent]:
        if as_of is not None and as_of < catalog.HISTORY_START:
            return []
        if self._metadata_supported is False or not self._ok or not self._live:
            return await self.mirror.list_events(as_of)
        try:
            found: dict[str, MemoryEvent] = {}
            units = 0
            tags = self._tag_filter(as_of)
            first = await self.client.alist_memories(bank_id=self.bank_id, limit=100, offset=0, **tags)
            pages = [first]
            step = len(first.items)
            if step and first.total > step:
                # Fetch the remaining pages at the same time rather than one after another.
                pages += await asyncio.gather(*(
                    self.client.alist_memories(bank_id=self.bank_id, limit=step, offset=off, **tags)
                    for off in range(step, first.total, step)))
            for page in pages:
                for item in page.items:
                    units += 1
                    ev = MemoryEvent.from_metadata(item.metadata)
                    if ev and _visible(ev, as_of):
                        found[ev.event_id] = ev
        except Exception as err:  # noqa: BLE001
            self._fail("list", err)
            return await self.mirror.list_events(as_of)
        if units and not found:
            # The server stored the facts but returned no metadata: the numbers come
            # from the mirror, recall and reflect still use Hindsight.
            self._metadata_supported = False
            return await self.mirror.list_events(as_of)
        self._metadata_supported = True
        return sorted(found.values(), key=lambda e: (e.day, e.time))

    async def recall(self, query: str, as_of: date | None = None, limit: int = 6) -> list[MemoryHit]:
        if as_of is not None and as_of < catalog.HISTORY_START:
            return []
        live = as_of is None or as_of >= catalog.DEMO_TODAY
        try:
            resp = await self.client.arecall(
                bank_id=self.bank_id,
                query=query,
                max_tokens=2048,
                budget="mid",
                types=None if live else ["world", "experience"],
                **self._tag_filter(as_of),
            )
        except Exception as err:  # noqa: BLE001
            self._fail("recall", err)
            return await self.mirror.recall(query, as_of, limit)
        hits: list[MemoryHit] = []
        seen: set[str] = set()
        for r in resp.results:
            ev = MemoryEvent.from_metadata(r.metadata)
            if ev and not _visible(ev, as_of):
                continue
            key = ev.event_id if ev else r.text
            if key in seen:
                continue
            seen.add(key)
            day = ev.day if ev else _parse_day(r.occurred_start or r.mentioned_at)
            hits.append(MemoryHit(text=r.text, day=day, event=ev, source="hindsight"))
            if len(hits) >= limit:
                break
        return hits

    async def reflect(self, question: str, as_of: date | None = None) -> str | None:
        if as_of is not None and as_of < catalog.HISTORY_START:
            return None
        live = as_of is None or as_of >= catalog.DEMO_TODAY
        try:
            resp = await self.client.areflect(
                bank_id=self.bank_id,
                query=question,
                budget="low",
                fact_types=None if live else ["world", "experience"],
                exclude_mental_models=not live,
                **self._tag_filter(as_of),
            )
            return resp.text
        except Exception as err:  # noqa: BLE001
            self._fail("reflect", err)
            return None

    async def count(self, as_of: date | None = None) -> int:
        return len(await self.list_events(as_of))


def _parse_day(value: str | None) -> date | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).date()
    except ValueError:
        return None


def build_memory(settings) -> LocalMemory | HindsightMemory:
    mirror = LocalMemory(settings.data_dir / "memory_mirror.json")
    if settings.hindsight_api_key or settings.hindsight_self_hosted:
        return HindsightMemory(
            base_url=settings.hindsight_base_url,
            api_key=settings.hindsight_api_key,
            bank_id=settings.hindsight_bank_id,
            mirror=mirror,
        )
    return mirror
