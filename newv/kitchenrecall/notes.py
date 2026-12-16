"""Turn a kitchen message ("Chicken khatam 8:40 pe, 12 biryani orders mana kiye") into a MemoryEvent.

A rule-based parser handles English and Hinglish offline. With Groq, the LLM
extracts the details instead, and the parser fills anything it missed.
"""

from __future__ import annotations

import json
import re
import uuid
from datetime import date

from . import catalog
from .llm import LLM
from .memory import MemoryEvent

KINDS = ["stockout", "waste", "late_delivery", "short_weight", "quality", "price_change", "event_demand", "rule", "note"]

_WEEKDAY_WORDS = {
    "monday": "Mon", "mon": "Mon", "somvar": "Mon", "tuesday": "Tue", "tue": "Tue", "mangalvar": "Tue",
    "wednesday": "Wed", "wed": "Wed", "budhvar": "Wed", "thursday": "Thu", "thu": "Thu", "guruvar": "Thu",
    "friday": "Fri", "fri": "Fri", "shukravar": "Fri", "saturday": "Sat", "sat": "Sat", "shanivar": "Sat",
    "sunday": "Sun", "sun": "Sun", "ravivar": "Sun",
}

_KIND_WORDS = [
    ("rule", ["mat lena", "mat lo", "mat le", "don't buy", "dont buy", "do not buy", "never buy", "stop buying",
              "na lena", "nahi lena", "se hi lo", "only buy", "always buy"]),
    ("stockout", ["khatam", "ran out", "run out", "finished", "out of stock", "sold out"]),
    ("quality", ["smell", "badbu", "quality", "wapas", "returned", "sent back", "khatta", "sour", "stale", "baasi",
                 "fatty", "paani", "watery", "not fresh", "rejected"]),
    ("waste", ["phenk", "thrown", "threw", "throw", "waste", "kharab", "spoil", "sad gay", "rotten", "expired"]),
    ("short_weight", ["short", "kam aaya", "kam hai", "kam tha", "bill pe", "weigh", "underweight", "hi hai"]),
    ("late_delivery", ["late", "der se", "der ho", "delay"]),
    ("price_change", ["rate", "price", "mehnga", "badha", "costlier", "increased"]),
    ("event_demand", ["match", "ipl", "baarish", "barish", "rain", "festival", "rush"]),
]


def _find_supplier(text: str) -> list[str]:
    low = text.lower()
    hits = []
    for alias in sorted(catalog.SUPPLIER_ALIASES, key=len, reverse=True):
        pos = low.find(alias)
        if pos >= 0 and catalog.SUPPLIER_ALIASES[alias] not in [c for _, c in hits]:
            hits.append((pos, catalog.SUPPLIER_ALIASES[alias]))
    return [c for _, c in sorted(hits)]


def _find_ingredient(text: str) -> str | None:
    for w in re.findall(r"[a-zA-Z]+", text.lower()):
        if w in catalog.INGREDIENT_ALIASES:
            return catalog.INGREDIENT_ALIASES[w]
    return None


def _find_weekday(text: str) -> str | None:
    for w in re.findall(r"[a-zA-Z]+", text.lower()):
        if w in _WEEKDAY_WORDS:
            return _WEEKDAY_WORDS[w]
    return None


def _find_time(text: str, evening: bool = False) -> str | None:
    """'8:40' -> '20:40' when the event happens in the evening (a run-out); '9:50' stays a morning time."""
    m = re.search(r"\b(\d{1,2})[:.](\d{2})\s*(am|pm)?", text.lower())
    if not m:
        return None
    h, mi, ampm = int(m.group(1)), int(m.group(2)), m.group(3)
    if ampm == "pm" and h < 12:
        h += 12
    elif ampm == "am" and h == 12:
        h = 0
    elif ampm is None and evening and 1 <= h <= 11:
        h += 12
    return f"{h:02d}:{mi:02d}"


def _kg(text: str) -> list[float]:
    return [float(x) for x in re.findall(r"(\d+(?:\.\d+)?)\s*(?:kg|kilo|litre|liter|l\b)", text.lower())]


def detect_kind(text: str) -> str:
    low = text.lower()
    for kind, words in _KIND_WORDS:
        if any(w in low for w in words):
            return kind
    return "note"


def parse_note(text: str, day: date, author: str = "Ravi (owner)", time: str = "") -> MemoryEvent:
    kind = detect_kind(text)
    sups = _find_supplier(text)
    ing = _find_ingredient(text)
    data: dict[str, str] = {}
    summary = text.strip()

    if kind == "rule":
        wd = _find_weekday(text) or "any"
        avoid = sups[0] if sups else None
        prefer = sups[1] if len(sups) > 1 else None
        low = text.lower()
        if avoid and ("se hi lo" in low or "only buy" in low or "always buy" in low) and len(sups) == 1:
            avoid, prefer = None, sups[0]
        if avoid:
            data["supplier_avoid"] = avoid
        if prefer:
            data["prefer"] = prefer
        data["weekday"] = wd
        data["ingredient"] = ing or "any"
        parts = []
        when = "" if wd == "any" else f" on {catalog.WEEKDAY_NAMES[catalog.WEEKDAYS.index(wd)]}s"
        what = catalog.INGREDIENTS[ing]["name"].lower() if ing else "anything"
        if avoid:
            parts.append(f"do not buy {what} from {catalog.SUPPLIERS[avoid]['name']}{when}")
        if prefer:
            parts.append(f"buy {what} from {catalog.SUPPLIERS[prefer]['name']}{when}")
        summary = "Owner's rule: " + ("; ".join(parts) if parts else text.strip()) + "."
    elif kind == "stockout":
        data["ingredient"] = ing or "chicken"
        t = _find_time(text, evening=True)
        if t:
            data["runout_time"] = t
        nums = re.findall(r"(\d+)\s*(biryani|orders?|chicken 65|c65)", text.lower())
        cb = sum(int(n) for n, w in nums if w == "biryani")
        c65 = sum(int(n) for n, w in nums if w in ("chicken 65", "c65"))
        orders = sum(int(n) for n, w in nums if w.startswith("order"))
        if not cb and orders:
            cb = orders
        if cb:
            data["lost_chicken_biryani"] = str(cb)
        if c65:
            data["lost_chicken_65"] = str(c65)
        name = catalog.INGREDIENTS.get(data["ingredient"], {"name": "Stock"})["name"]
        summary = f"{name} ran out" + (f" at {t}" if t else "") + (f"; about {cb + c65} orders turned away" if cb + c65 else "") + "."
    elif kind == "waste":
        q = _kg(text)
        data["ingredient"] = ing or "unknown"
        if q:
            data["qty"] = f"{q[0]:g}"
        name = catalog.INGREDIENTS.get(ing, {"name": "Food"})["name"]
        summary = f"{q[0]:g} kg {name.lower()} thrown away." if q else f"{name} thrown away."
    elif kind == "short_weight":
        q = _kg(text) or [float(x) for x in re.findall(r"(\d+(?:\.\d+)?)", text)]
        data["ingredient"] = ing or "paneer"
        if sups:
            data["supplier"] = sups[0]
        elif data["ingredient"] in catalog.SUPPLIERS["C"]["prices"]:
            data["supplier"] = "C"
        if len(q) >= 2:
            received, billed = min(q[:2]), max(q[:2])
            data["billed_kg"], data["received_kg"] = f"{billed:g}", f"{received:g}"
            summary = f"Billed {billed:g} kg {data['ingredient']} but only {received:g} kg arrived."
    elif kind == "late_delivery":
        if sups:
            data["supplier"] = sups[0]
        data["ingredient"] = ing or (next(iter(catalog.SUPPLIERS[sups[0]]["prices"])) if sups else "unknown")
        t = _find_time(text)  # deliveries come in the morning: "9:50" means 09:50
        if t and sups:
            h, m = (int(x) for x in t.split(":"))
            due = catalog.SUPPLIERS[sups[0]]["due"]
            dh, dm = (int(x) for x in due.split(":"))
            data.update({"arrived": t, "due": due, "minutes_late": str(max(0, h * 60 + m - dh * 60 - dm))})
        who = catalog.SUPPLIERS[sups[0]]["name"] if sups else "A supplier"
        summary = f"{who} delivered late" + (f", at {data['arrived']}" if "arrived" in data else "") + "."
    elif kind == "price_change":
        nums = [float(x) for x in re.findall(r"(\d+(?:\.\d+)?)", text)]
        if sups:
            data["supplier"] = sups[0]
        if ing:
            data["ingredient"] = ing
        if len(nums) >= 2:
            data["old_price"], data["new_price"] = f"{nums[0]:g}", f"{nums[1]:g}"
            summary = f"Price of {ing or 'an item'} went from Rs {nums[0]:g} to Rs {nums[1]:g}."
    elif kind == "quality":
        if sups:
            data["supplier"] = sups[0]
        if ing:
            data["ingredient"] = ing
            if not sups and len(catalog.supplier_for(ing)) == 1:
                data["supplier"] = catalog.supplier_for(ing)[0]
        q = _kg(text)
        if q:
            data["rejected_kg"] = f"{q[0]:g}"
        who = catalog.SUPPLIERS[data["supplier"]]["name"] if "supplier" in data else "A supplier"
        what = catalog.INGREDIENTS[ing]["name"].lower() if ing else "delivery"
        summary = f"Quality problem: {who}'s {what} was not good" + (f"; {q[0]:g} kg sent back." if q else ".")
    elif kind == "event_demand":
        low = text.lower()
        data["event"] = "ipl" if ("match" in low or "ipl" in low) else ("rain" if ("baarish" in low or "barish" in low or "rain" in low) else "busy")
        summary = {"ipl": "IPL match night.", "rain": "Rain; more delivery orders.", "busy": "Busy night."}[data["event"]]

    return MemoryEvent(
        event_id=f"{day.isoformat()}-{kind}-live-{uuid.uuid4().hex[:6]}",
        day=day, kind=kind, note=text.strip(), summary=summary, author=author, time=time, data=data,
    )


EXTRACT_PROMPT = """Extract the details of this restaurant kitchen message. Reply with JSON only.
Suppliers: A = Sri Lakshmi Poultry (chicken, mutton), B = Royal Chicken Centre (chicken),
C = Sai Krishna Dairy (paneer, curd, cream, butter), D = Fresh Farm Traders (onion, tomato, mixed veg),
E = Annapurna Wholesale (rice).
Ingredients: chicken, mutton, paneer, curd, cream, butter, onion, tomato, mixed_veg, rice.
Fields (leave out what the message does not say; numbers as plain numbers):
kind: one of stockout, waste, late_delivery, short_weight, quality, price_change, event_demand, rule, note
summary: one plain English sentence of what happened
ingredient, supplier (A-E), supplier_avoid (A-E), prefer (A-E), weekday (Mon..Sun or any),
runout_time (HH:MM 24h), lost_chicken_biryani, lost_chicken_65, qty (kg), billed_kg, received_kg,
arrived (HH:MM), old_price, new_price, event (ipl, rain, festival), rejected_kg
Message: """


async def extract_note(text: str, day: date, author: str, time: str, llm: LLM) -> MemoryEvent:
    ev = parse_note(text, day, author, time)
    if not llm.enabled:
        return ev
    try:
        msg = await llm.complete([{"role": "user", "content": EXTRACT_PROMPT + text}], temperature=0, json_mode=True)
        got = json.loads(msg.content or "{}")
    except Exception:  # noqa: BLE001 - the parser's result stands
        return ev
    kind = got.get("kind")
    if kind in KINDS:
        ev.kind = kind
        ev.event_id = f"{day.isoformat()}-{kind}-live-{uuid.uuid4().hex[:6]}"
    if isinstance(got.get("summary"), str) and got["summary"].strip():
        ev.summary = got["summary"].strip()
    for key in ("ingredient", "supplier", "supplier_avoid", "prefer", "weekday", "runout_time",
                "lost_chicken_biryani", "lost_chicken_65", "qty", "billed_kg", "received_kg",
                "arrived", "old_price", "new_price", "event", "rejected_kg"):
        val = got.get(key)
        if val in (None, ""):
            continue
        if key in ("supplier", "supplier_avoid", "prefer") and val not in catalog.SUPPLIERS:
            continue
        if key == "ingredient" and val not in catalog.INGREDIENTS:
            continue
        ev.data[key] = str(val)
    if ev.kind == "late_delivery" and "arrived" in ev.data and "supplier" in ev.data:
        due = catalog.SUPPLIERS[ev.data["supplier"]]["due"]
        try:
            ah, am = (int(x) for x in ev.data["arrived"].split(":"))
            dh, dm = (int(x) for x in due.split(":"))
            ev.data.update({"due": due, "minutes_late": str(max(0, ah * 60 + am - dh * 60 - dm))})
        except ValueError:
            pass
    return ev
