"""One place that ties the database, the memory and the LLM together for the web app and the agent."""

from __future__ import annotations

import asyncio
from datetime import date, datetime, timedelta

from . import analytics, catalog, ops, suggest
from .auth import Auth, secret_for
from .brief import template_en, weekly_facts, write_brief
from .config import Settings
from .db import KitchenDB
from .generator import generate
from .insights import Index, evidence, lessons, supplier_report
from .llm import LLM
from .memory import HindsightMemory, LocalMemory, MemoryEvent, build_memory
from .notes import extract_note
from .planner import next_weekday, plan_order


class KitchenService:
    def __init__(self, settings: Settings, memory=None, llm: LLM | None = None):
        self.settings = settings
        self.db = KitchenDB(settings.data_dir / "kitchen.db")
        self.memory = memory or build_memory(settings)
        self.llm = llm or LLM(settings)
        self._brief_cache: dict[tuple[str, str], dict] = {}
        self.auth = Auth(self.db, secret_for(settings))

    async def startup(self) -> None:
        self.auth.ensure_demo_users(catalog.DEMO_ACCOUNTS)
        if not isinstance(self.memory, HindsightMemory):
            await self.memory.setup()      # Hindsight connects in the background: load_demo_if_empty

    def now(self) -> tuple[int, int]:
        """Time of day in the demo restaurant: pinned (KITCHENRECALL_CLOCK=19:00) or the real clock."""
        if self.settings.clock and self.settings.clock != "live":
            h, m = (int(x) for x in self.settings.clock.split(":"))
            return h, m
        t = datetime.now()
        return t.hour, t.minute

    def now_label(self) -> str:
        h, m = self.now()
        return f"{h:02d}:{m:02d}"

    # -- the replay slider -------------------------------------------------

    @staticmethod
    def clamp_week(week: int | None) -> int:
        if week is None:
            return catalog.HISTORY_WEEKS
        return max(0, min(catalog.HISTORY_WEEKS, int(week)))

    def as_of(self, week: int) -> date:
        return catalog.as_of_for_week(self.clamp_week(week))

    def _memory_as_of(self, week: int) -> date | None:
        """None means 'everything, including today's notes'."""
        week = self.clamp_week(week)
        return None if week >= catalog.HISTORY_WEEKS else self.as_of(week)

    async def events(self, week: int) -> list[MemoryEvent]:
        return await self.memory.list_events(self._memory_as_of(week))

    async def state(self, week: int) -> dict:
        week = self.clamp_week(week)
        evs = await self.events(week)
        return {
            "restaurant": catalog.RESTAURANT,
            "today": catalog.DEMO_TODAY.isoformat(),
            "today_label": catalog.fmt_day(catalog.DEMO_TODAY) + " 2026",
            "week": week,
            "max_week": catalog.HISTORY_WEEKS,
            "as_of": self.as_of(week).isoformat(),
            "as_of_label": catalog.fmt_day(self.as_of(week)),
            "memory": self.memory.status(),
            "memory_count": len(evs),
            "llm": self.llm.status(),
            "has_data": self.db.last_sales_day() is not None,
            "suppliers": {k: v["name"] for k, v in catalog.SUPPLIERS.items()},
            "clock": self.now_label(),
        }

    # -- features ----------------------------------------------------------

    def target_for(self, week: int, weekday: int | None = None, target: date | None = None) -> date:
        if target:
            return target
        return next_weekday(self.as_of(week), 4 if weekday is None else weekday)

    async def plan(self, week: int, weekday: int | None = None, target: date | None = None,
                   use_memory: bool = True) -> dict:
        week = self.clamp_week(week)
        evs = await self.events(week) if use_memory else []
        return plan_order(self.db, evs, self.target_for(week, weekday, target), self.as_of(week), use_memory)

    def _week_end(self, week: int) -> date:
        as_of = self.as_of(week)
        return as_of if as_of.weekday() == 6 else as_of - timedelta(days=as_of.weekday() + 1)

    async def brief(self, week: int, lang: str = "en") -> dict:
        week = self.clamp_week(week)
        facts = weekly_facts(self.db, await self.events(week), self._week_end(week), self.as_of(week))
        if not facts:
            return {"facts": None, "text": "No full week of sales yet. Move the slider forward.", "written_by": "template", "note": None}
        key = (lang, template_en(facts))  # same facts, same language: reuse the AI's wording
        out = self._brief_cache.get(key)
        if out is None:
            out = await write_brief(facts, lang, self.llm)
            if out["written_by"] == "llm":
                self._brief_cache[key] = out
        return {"facts": facts, **out}

    async def lessons(self, week: int, reflect: bool = False) -> dict:
        week = self.clamp_week(week)
        evs = await self.events(week)
        items = [l.to_dict() for l in lessons(self.db, Index.build(evs), self.as_of(week))]
        reflection = None
        if reflect and evs:
            reflection = await self.memory.reflect(
                "What are the biggest recurring problems in this kitchen, and what should Ravi do about each? "
                "Give at most 4 short points with dates as evidence.", self._memory_as_of(week))
        return {"lessons": items, "reflection": reflection, "memory_count": len(evs)}

    async def recent_memories(self, week: int, limit: int = 12) -> list[dict]:
        evs = await self.events(week)
        return evidence(evs[-limit:]) if evs else []

    async def remember(self, text: str, author: str = "Ravi (owner)") -> MemoryEvent:
        ev = await extract_note(text, catalog.DEMO_TODAY, author, self.now_label(), self.llm)
        await self.memory.retain([ev])
        return ev

    # -- the live day (always the demo 'today', with all memory) -------------------

    async def today_index(self) -> tuple[list[MemoryEvent], Index]:
        evs = await self.events(catalog.HISTORY_WEEKS)
        return evs, Index.build(evs)

    async def stock(self) -> dict:
        _, idx = await self.today_index()
        return analytics.live_stock(self.db, idx, catalog.DEMO_TODAY, self.now())

    async def prep(self) -> dict:
        evs, idx = await self.today_index()
        return analytics.prep_plan(self.db, evs, idx, catalog.DEMO_TODAY, self.now())

    async def rush(self, week: int) -> dict:
        return analytics.rush_hours(self.db, self.as_of(week))

    async def popular(self, week: int, money: bool) -> dict:
        return analytics.popular(self.db, self.as_of(week), money)

    async def usage(self, week: int) -> dict:
        idx = Index.build(await self.events(week))
        return analytics.usage(self.db, idx, self.as_of(week))

    async def scorecard(self, week: int) -> dict:
        idx = Index.build(await self.events(week))
        return suggest.supplier_scorecard(self.db, idx, self.as_of(week))

    async def ideas(self, week: int) -> dict:
        idx = Index.build(await self.events(week))
        return suggest.dish_ideas(self.db, idx, self.as_of(week))

    async def deliveries(self, money: bool) -> dict:
        evs, _ = await self.today_index()
        return ops.deliveries_today(self.db, evs, catalog.DEMO_TODAY, money)

    async def receive(self, po_id: int, billed: float, received: float, arrived: str, quality: str,
                      note: str, user: dict) -> dict:
        po, evs = ops.receive(self.db, po_id, billed, received, arrived, quality, note, user, catalog.DEMO_TODAY)
        if evs:
            await self.memory.retain(evs)
        return {"delivery": po, "remembered": [e.to_dict() for e in evs]}

    async def buy_list(self) -> dict:
        evs, idx = await self.today_index()
        return ops.buy_list(self.db, evs, idx, catalog.DEMO_TODAY, self.now())

    async def place_orders(self) -> dict:
        buy = await self.buy_list()
        if buy["placed"]:
            raise ValueError(f"Orders for {buy['target_label']} were already placed")
        return {"placed": ops.place_orders(self.db, buy), "messages": buy["messages"]}

    def take_order(self, body: dict, user: dict) -> dict:
        channel, table, items, note = ops.check_order(body)
        h, m = self.now()
        oid = self.db.add_order(catalog.DEMO_TODAY, f"{h:02d}:{m:02d}", channel, table, items, note,
                                ops.author_of(user))
        for d, q in items.items():
            self.db.add_live_sale(catalog.DEMO_TODAY, h, d, q)
        return self.db.order(oid)

    def set_order_status(self, oid: int, status: str, role: str) -> dict:
        o = self.db.order(oid)
        if not o or o["day"] != catalog.DEMO_TODAY.isoformat():
            raise LookupError("No such order today")
        if status not in ops.ORDER_FLOW.get(o["status"], set()):
            raise ValueError(f"Can't go from {o['status']} to {status}")
        if role == "chef" and status not in ("cooking", "ready"):
            raise PermissionError("The kitchen can only mark orders cooking or ready")
        self.db.set_order_status(oid, status)
        if status == "cancelled":  # it never sold
            h = int(o["time"][:2])
            for d, q in o["items"].items():
                self.db.add_live_sale(catalog.DEMO_TODAY, h, d, -q)
        return self.db.order(oid)

    async def search(self, query: str, week: int, limit: int = 6) -> list[dict]:
        hits = await self.memory.recall(query, self._memory_as_of(week), limit)
        return [h.to_dict() for h in hits]

    async def ask(self, question: str, week: int) -> dict:
        """A 'why' question: Hindsight reflects over memory; offline, show the closest memories."""
        as_of = self._memory_as_of(week)
        hits = await self.search(question, week, limit=5)
        answer = await self.memory.reflect(question, as_of)
        return {"answer": answer, "source": "hindsight-reflect" if answer else "memories", "memories": hits}

    async def supplier(self, code: str, week: int) -> dict:
        week = self.clamp_week(week)
        idx = Index.build(await self.events(week))
        return supplier_report(self.db, idx, code, self.as_of(week))

    async def import_pos(self, text: str) -> int:
        return self.db.import_pos_csv(text)

    # -- demo data ---------------------------------------------------------

    async def load_demo_if_empty(self) -> dict | None:
        """Fill an empty database with the demo restaurant (first run, a database from before v2,
        or a fresh server copy: on Vercel every copy starts with an empty disk). Memories already in
        Hindsight are kept, so a new copy never wipes what the kitchen taught it."""
        empty = not (self.db.last_sales_day() and self.db.stock_count(catalog.DEMO_TODAY))
        if not isinstance(self.memory, HindsightMemory):
            return await self.seed(reset=True) if empty else None
        # Never make the first visitor wait for Hindsight: fill the local database and the local
        # copy of memory now (a few hundred ms), and connect to Hindsight in the background. It fills
        # the bank only if the bank is empty.
        out = await self.seed(reset=True, keep_memory=True) if empty else None
        self.memory.connect_in_background(generate().events)
        if self.llm.enabled:
            self._warm_llm = asyncio.get_running_loop().run_in_executor(None, lambda: self.llm.client)
        return out

    async def memory_ready(self) -> None:
        """Wait until the background connection to Hindsight has finished (tests, scripts)."""
        task = getattr(self.memory, "connecting", None)
        if task is not None:
            await task

    async def seed(self, reset: bool = True, log=print, keep_memory: bool = False) -> dict:
        """Load the demo. keep_memory: Hindsight already has the demo's memories, so only the
        local database and the local copy of memory are refilled."""
        h = generate()
        if reset:
            self.db.reset()
            if keep_memory:
                await self.memory.mirror.reset()
            else:
                await self.memory.reset()
        self.db.add_sales(h.sales)
        self.db.add_hourly(h.hourly)
        self.db.add_deliveries(h.deliveries)
        self.settings.data_dir.mkdir(parents=True, exist_ok=True)
        self.db.export_pos_csv(self.settings.data_dir / "pos_sales_export.csv")
        log(f"Sales: {len(h.sales)} rows, bills: {len(h.deliveries)} rows. Saving {len(h.events)} kitchen messages to memory...")
        if keep_memory:
            await self.memory.mirror.retain(h.events)
            self.memory._list_cache.clear()
        else:
            await self.memory.retain(h.events)
        today = ops.seed_today(self.db, h.events, catalog.DEMO_TODAY, self.now())
        log(f"Today ({catalog.fmt_day(catalog.DEMO_TODAY)}, clock {self.now_label()}): {today['orders']} orders so far, "
            f"{today['purchase_orders']} items ordered from suppliers.")
        status = self.memory.status()
        log(f"Memory: {status['detail']}")
        return {"sales": len(h.sales), "deliveries": len(h.deliveries), "memories": len(h.events), "memory": status}


def is_local(memory) -> bool:
    return isinstance(memory, LocalMemory)
