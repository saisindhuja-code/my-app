"""KitchenRecall web app. Run: uvicorn kitchenrecall.app:app --reload

Every /api route checks the login cookie and the role on the server. The page only hides
what a role can't use; the server is what refuses it.
"""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from datetime import date
from pathlib import Path

from fastapi import Depends, FastAPI, File, HTTPException, Request, Response, UploadFile
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import auth as authmod
from . import catalog, ops
from .agent import Agent
from .config import load_settings
from .service import KitchenService

logging.basicConfig(level=logging.INFO)
STATIC = Path(__file__).resolve().parent.parent / "static"
COOKIE = "kr_session"

svc: KitchenService | None = None
agent: Agent | None = None


@asynccontextmanager
async def lifespan(_: FastAPI):
    global svc, agent
    svc = KitchenService(load_settings())
    await svc.startup()
    # First run, or a database from before v2 (no stock count for the demo day): load the demo data.
    if not svc.db.last_sales_day() or not svc.db.stock_count(catalog.DEMO_TODAY):
        await svc.seed(reset=True)
    agent = Agent(svc)
    yield


app = FastAPI(title="KitchenRecall", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=STATIC), name="static")


@app.middleware("http")
async def no_store(request: Request, call_next):
    resp = await call_next(request)
    if request.url.path.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-store"
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Frame-Options"] = "DENY"
    resp.headers["Referrer-Policy"] = "same-origin"
    return resp


# -- who is asking ---------------------------------------------------------------------

# Async on purpose: FastAPI runs plain 'def' dependencies on worker threads, and the one SQLite
# connection must only be used from the event loop.
async def current_user(request: Request) -> dict:
    user = svc.auth.session_user(request.cookies.get(COOKIE))
    if not user:
        raise HTTPException(401, "Please log in")
    return user


def need(perm: str):
    async def dep(user: dict = Depends(current_user)) -> dict:
        if not authmod.can(user["role"], perm):
            raise HTTPException(403, "Your role can't see this")
        return user
    return dep


def money(user: dict) -> bool:
    return authmod.can(user["role"], "money")


def week_for(user: dict, week: int | None) -> int:
    """Only the owner can replay the past; everyone else always sees today."""
    return svc.clamp_week(week if authmod.can(user["role"], "replay") else None)


def bad_request(err: Exception) -> HTTPException:
    return HTTPException(400, str(err))


# -- pages -------------------------------------------------------------------------------

@app.get("/")
async def index(request: Request):
    if not svc.auth.session_user(request.cookies.get(COOKIE)):
        return RedirectResponse("/login", status_code=303)
    return FileResponse(STATIC / "index.html")


@app.get("/login")
async def login_page():
    return FileResponse(STATIC / "login.html")


# -- login -------------------------------------------------------------------------------

class LoginIn(BaseModel):
    username: str = Field(max_length=40)
    password: str = Field(max_length=200)


@app.get("/api/login-info")
async def login_info():
    accounts = []
    if svc.settings.demo_logins:
        for a in catalog.DEMO_ACCOUNTS:
            # Offer the one-click button only while the demo password still works.
            if svc.auth.check_password(a["username"], a["password"]):
                accounts.append({"username": a["username"], "password": a["password"], "name": a["name"],
                                 "role": a["role"], "role_label": authmod.ROLES[a["role"]]["label"]})
    return {"restaurant": catalog.RESTAURANT["name"], "demo_accounts": accounts}


@app.post("/api/login")
async def login(body: LoginIn, response: Response):
    if svc.auth.locked(body.username.strip().lower()):
        raise HTTPException(429, "Too many wrong tries. Wait a minute and try again.")
    user = svc.auth.check_password(body.username, body.password)
    if not user:
        raise HTTPException(401, "Wrong username or password")
    token = svc.auth.start_session(user["username"])
    response.set_cookie(COOKIE, token, max_age=authmod.SESSION_HOURS * 3600, httponly=True, samesite="lax",
                        secure=svc.settings.secure_cookies, path="/")
    return authmod.describe(user)


@app.post("/api/logout")
async def logout(request: Request, response: Response):
    svc.auth.end_session(request.cookies.get(COOKIE))
    response.delete_cookie(COOKIE, path="/")
    return {"ok": True}


@app.get("/api/me")
async def me(user: dict = Depends(current_user)):
    return authmod.describe(user)


# -- everyone ------------------------------------------------------------------------------

@app.get("/api/state")
async def state(week: int | None = None, user: dict = Depends(current_user)):
    s = await svc.state(week_for(user, week))
    s["user"] = authmod.describe(user)
    if not authmod.can(user["role"], "replay"):
        for key in ("memory", "llm", "memory_count", "suppliers"):
            s.pop(key, None)
        s["llm_on"] = svc.llm.enabled
    return s


class ChatIn(BaseModel):
    message: str = Field(max_length=1000)
    week: int | None = None
    history: list[dict] = []


@app.post("/api/chat")
async def chat(body: ChatIn, user: dict = Depends(need("chat"))):
    if not body.message.strip():
        raise HTTPException(400, "Empty message")
    return await agent.reply(body.message.strip(), week_for(user, body.week), body.history, user=user)


class NoteIn(BaseModel):
    text: str = Field(min_length=2, max_length=500)


@app.post("/api/remember")
async def remember(body: NoteIn, user: dict = Depends(need("notes"))):
    ev = await svc.remember(body.text, ops.author_of(user))  # the author is whoever is logged in
    return {"saved": ev.to_dict()}


# -- owner: planning, memory, money ----------------------------------------------------------

@app.get("/api/plan")
async def plan(week: int | None = None, weekday: str | None = None, target: str | None = None,
               memory: bool = True, user: dict = Depends(need("plan"))):
    wd = catalog.WEEKDAYS.index(weekday) if weekday in catalog.WEEKDAYS else None
    t = date.fromisoformat(target) if target else None
    return await svc.plan(week_for(user, week), wd, t, use_memory=memory)


@app.get("/api/brief")
async def brief(week: int | None = None, lang: str = "en", user: dict = Depends(need("brief"))):
    return await svc.brief(week_for(user, week), lang)


@app.get("/api/lessons")
async def lessons(week: int | None = None, reflect: bool = False, user: dict = Depends(need("memory"))):
    return await svc.lessons(week_for(user, week), reflect)


KITCHEN_KINDS = {"stockout", "waste", "event_demand", "quality", "note"}
STORES_KINDS = {"late_delivery", "short_weight", "quality", "price_change", "rule"}


@app.get("/api/memories")
async def memories(week: int | None = None, limit: int = 12, user: dict = Depends(need("notes"))):
    limit = max(1, min(limit, 60))
    role = user["role"]
    if role == "owner":
        return {"memories": await svc.recent_memories(week_for(user, week), limit)}
    kinds = KITCHEN_KINDS if role == "chef" else STORES_KINDS
    evs = [e for e in await svc.events(catalog.HISTORY_WEEKS) if e.kind in kinds]
    from .insights import evidence
    return {"memories": evidence(evs[-limit:])}


@app.get("/api/suppliers")
async def suppliers(week: int | None = None, user: dict = Depends(need("suppliers"))):
    return await svc.scorecard(week_for(user, week))


@app.get("/api/supplier/{code}")
async def supplier(code: str, week: int | None = None, user: dict = Depends(need("deliveries"))):
    if code not in catalog.SUPPLIERS:
        raise HTTPException(404, "Unknown supplier")
    return await svc.supplier(code, week_for(user, week))


@app.get("/api/ideas")
async def ideas(week: int | None = None, user: dict = Depends(need("ideas"))):
    return await svc.ideas(week_for(user, week))


@app.post("/api/pos-upload")
async def pos_upload(file: UploadFile = File(...), user: dict = Depends(need("demo"))):
    raw = await file.read(2_000_001)
    if len(raw) > 2_000_000:
        raise HTTPException(413, "File too big")
    try:
        n = await svc.import_pos(raw.decode("utf-8-sig"))
    except (KeyError, ValueError, UnicodeDecodeError) as err:
        raise HTTPException(400, f"Could not read the CSV: {err}") from err
    return {"rows": n}


@app.post("/api/reset-demo")
async def reset_demo(user: dict = Depends(need("demo"))):
    return await svc.seed(reset=True)


# -- owner + kitchen: sales, rush hours, stock, prep -----------------------------------------------

@app.get("/api/rush")
async def rush(week: int | None = None, user: dict = Depends(need("rush"))):
    return await svc.rush(week_for(user, week))


@app.get("/api/popular")
async def popular(week: int | None = None, user: dict = Depends(need("sales"))):
    return await svc.popular(week_for(user, week), money(user))


@app.get("/api/usage")
async def usage(week: int | None = None, user: dict = Depends(need("usage"))):
    return await svc.usage(week_for(user, week))


@app.get("/api/stock")
async def stock(user: dict = Depends(need("stock.low"))):
    s = await svc.stock()
    if not authmod.can(user["role"], "stock"):  # stores staff: only what needs buying or checking
        keep = ("ingredient", "name", "unit", "left", "pending", "status", "runout", "days_cover")
        s["rows"] = [{k: r[k] for k in keep} for r in s["rows"]
                     if r["status"] != "ok" or (r["days_cover"] is not None and r["days_cover"] < 3)]
    return s


@app.get("/api/prep")
async def prep(user: dict = Depends(need("prep"))):
    return await svc.prep()


# -- stores: deliveries and the buy list -----------------------------------------------------------

@app.get("/api/deliveries")
async def deliveries(user: dict = Depends(need("deliveries"))):
    return await svc.deliveries(authmod.can(user["role"], "prices"))


class ReceiveIn(BaseModel):
    billed_qty: float
    received_qty: float
    arrived: str = Field(pattern=r"^\d{2}:\d{2}$")
    quality: str = "good"
    note: str = Field("", max_length=300)


@app.post("/api/deliveries/{po_id}/receive")
async def receive(po_id: int, body: ReceiveIn, user: dict = Depends(need("deliveries"))):
    try:
        return await svc.receive(po_id, body.billed_qty, body.received_qty, body.arrived, body.quality,
                                 body.note, user)
    except ValueError as err:
        raise bad_request(err) from err


@app.get("/api/buy-list")
async def buy_list(user: dict = Depends(need("buy"))):
    return await svc.buy_list()


@app.post("/api/buy-list/place")
async def place(user: dict = Depends(need("buy"))):
    try:
        return await svc.place_orders()
    except ValueError as err:
        raise bad_request(err) from err


# -- front of house: bookings and orders -------------------------------------------------------------

@app.get("/api/reservations")
async def reservations(days: int = 7, user: dict = Depends(need("reservations.view"))):
    days = max(1, min(days, 31))
    return ops.reservations_view(svc.db, catalog.DEMO_TODAY, days, authmod.can(user["role"], "reservations.edit"))


class ReservationIn(BaseModel):
    day: str
    time: str = Field(pattern=r"^\d{2}:\d{2}$")
    name: str = Field(max_length=60)
    phone: str = Field("", max_length=20)
    party: int
    table_no: str = Field("", max_length=20)
    notes: str = Field("", max_length=200)


@app.post("/api/reservations")
async def add_reservation(body: ReservationIn, user: dict = Depends(need("reservations.edit"))):
    try:
        r = ops.check_reservation(body.model_dump(), catalog.DEMO_TODAY)
    except ValueError as err:
        raise bad_request(err) from err
    rid = svc.db.add_reservation({**r, "created_by": ops.author_of(user)})
    return {"id": rid}


class StatusIn(BaseModel):
    status: str


@app.post("/api/reservations/{rid}/status")
async def reservation_status(rid: int, body: StatusIn, user: dict = Depends(need("reservations.edit"))):
    if body.status not in ops.RES_STATUSES:
        raise HTTPException(400, "Unknown status")
    if not svc.db.set_reservation_status(rid, body.status):
        raise HTTPException(404, "No such booking")
    return {"ok": True}


@app.get("/api/orders")
async def orders(user: dict = Depends(need("orders.kitchen"))):
    return ops.orders_view(svc.db, catalog.DEMO_TODAY, money(user))


class OrderIn(BaseModel):
    channel: str = "dine-in"
    table_no: str = Field("", max_length=10)
    items: dict[str, int]
    note: str = Field("", max_length=200)


@app.post("/api/orders")
async def take_order(body: OrderIn, user: dict = Depends(need("orders.take"))):
    try:
        return svc.take_order(body.model_dump(), user)
    except ValueError as err:
        raise bad_request(err) from err


@app.post("/api/orders/{oid}/status")
async def order_status(oid: int, body: StatusIn, user: dict = Depends(need("orders.kitchen"))):
    try:
        return svc.set_order_status(oid, body.status, user["role"])
    except LookupError as err:
        raise HTTPException(404, str(err)) from err
    except PermissionError as err:
        raise HTTPException(403, str(err)) from err
    except ValueError as err:
        raise bad_request(err) from err


# -- owner: the team ------------------------------------------------------------------------------------

@app.get("/api/team")
async def team(user: dict = Depends(need("team"))):
    return {"users": svc.auth.users(), "roles": {k: v["label"] for k, v in authmod.ROLES.items()}}


class NewUserIn(BaseModel):
    username: str = Field(max_length=30)
    name: str = Field(max_length=40)
    role: str
    password: str = Field(max_length=200)


@app.post("/api/team")
async def add_user(body: NewUserIn, user: dict = Depends(need("team"))):
    try:
        svc.auth.create_user(body.username, body.name, body.role, body.password)
    except ValueError as err:
        raise bad_request(err) from err
    return {"ok": True}


class PasswordIn(BaseModel):
    password: str = Field(max_length=200)


@app.post("/api/team/{username}/password")
async def set_password(username: str, body: PasswordIn, user: dict = Depends(need("team"))):
    if not svc.auth.user(username):
        raise HTTPException(404, "No such user")
    try:
        svc.auth.set_password(username, body.password)
    except ValueError as err:
        raise bad_request(err) from err
    return {"ok": True}


class ActiveIn(BaseModel):
    active: bool


@app.post("/api/team/{username}/active")
async def set_active(username: str, body: ActiveIn, user: dict = Depends(need("team"))):
    if username == user["username"]:
        raise HTTPException(400, "You can't switch off your own login")
    if not svc.auth.user(username):
        raise HTTPException(404, "No such user")
    svc.auth.set_active(username, body.active)
    return {"ok": True}


@app.post("/api/me/password")
async def my_password(body: PasswordIn, user: dict = Depends(current_user)):
    try:
        svc.auth.set_password(user["username"], body.password)
    except ValueError as err:
        raise bad_request(err) from err
    return {"ok": True}
