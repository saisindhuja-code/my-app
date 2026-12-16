"""Logins and roles.

Three kinds of people use KitchenRecall:

- owner:  the owner/CEO. Sees everything: money, suppliers, memory, the team.
- chef:   the kitchen. Sees quantities, prep, orders, rush hours. No money.
- worker: purchase & stores (gets the vegetables, chicken, dairy). Sees what to buy and
          receive, supplier rates and low stock. No sales or profit.

Passwords are stored as scrypt hashes; session tokens are random and stored hashed.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
import time
from datetime import datetime, timedelta

from .db import KitchenDB

ROLES = {
    "owner": {"label": "Owner / Admin", "home": "overview"},
    "chef": {"label": "Kitchen / Chef", "home": "kitchen"},
    "worker": {"label": "Purchase & Stores", "home": "deliveries"},
}

# What each role may do. The server checks these on every request; the page only hides buttons.
PERMISSIONS: dict[str, set[str]] = {
    "owner": {"money", "plan", "brief", "memory", "replay", "suppliers", "ideas", "team", "stock", "usage",
              "sales", "rush", "prep", "orders.take", "orders.kitchen", "reservations.edit",
              "reservations.view", "deliveries", "buy", "notes", "chat", "demo"},
    "chef": {"stock", "usage", "sales", "rush", "prep", "orders.kitchen", "reservations.view", "notes", "chat"},
    "worker": {"stock.low", "deliveries", "buy", "prices", "notes", "chat"},
}

SESSION_HOURS = 12
_MAX_FAILS = 5
_LOCK_SECONDS = 60


def can(role: str, perm: str) -> bool:
    perms = PERMISSIONS.get(role, set())
    return perm in perms or (perm == "prices" and "money" in perms) or (perm == "stock.low" and "stock" in perms)


def _hash(password: str, salt: bytes) -> bytes:
    return hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2 ** 14, r=8, p=1, dklen=32)


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


class Auth:
    def __init__(self, db: KitchenDB):
        self.db = db
        self._fails: dict[str, list[float]] = {}

    # -- users -----------------------------------------------------------------

    def create_user(self, username: str, name: str, role: str, password: str) -> None:
        username = username.strip().lower()
        if role not in ROLES:
            raise ValueError("Unknown role")
        if not username.isascii() or not username.replace(".", "").replace("_", "").isalnum():
            raise ValueError("Username: letters, numbers, dots and underscores only")
        if len(password) < 8:
            raise ValueError("Password must be at least 8 characters")
        if self.user(username):
            raise ValueError("That username is taken")
        salt = secrets.token_bytes(16)
        self.db.conn.execute(
            "INSERT INTO users (username, name, role, salt, pw_hash, active, created) VALUES (?, ?, ?, ?, ?, 1, ?)",
            (username, name.strip() or username, role, salt, _hash(password, salt), datetime.now().isoformat()))
        self.db.conn.commit()

    def user(self, username: str) -> dict | None:
        r = self.db.conn.execute("SELECT username, name, role, active FROM users WHERE username = ?",
                                 (username.strip().lower(),)).fetchone()
        return dict(r) if r else None

    def users(self) -> list[dict]:
        return [dict(r) for r in self.db.conn.execute(
            "SELECT username, name, role, active, created FROM users ORDER BY role, username")]

    def set_password(self, username: str, password: str) -> None:
        if len(password) < 8:
            raise ValueError("Password must be at least 8 characters")
        salt = secrets.token_bytes(16)
        self.db.conn.execute("UPDATE users SET salt = ?, pw_hash = ? WHERE username = ?",
                             (salt, _hash(password, salt), username))
        self.db.conn.execute("DELETE FROM sessions WHERE username = ?", (username,))
        self.db.conn.commit()

    def set_active(self, username: str, active: bool) -> None:
        self.db.conn.execute("UPDATE users SET active = ? WHERE username = ?", (1 if active else 0, username))
        if not active:
            self.db.conn.execute("DELETE FROM sessions WHERE username = ?", (username,))
        self.db.conn.commit()

    def count(self) -> int:
        return self.db.conn.execute("SELECT COUNT(*) AS n FROM users").fetchone()["n"]

    # -- login -------------------------------------------------------------------

    def locked(self, username: str) -> bool:
        now = time.time()
        recent = [t for t in self._fails.get(username, []) if now - t < _LOCK_SECONDS]
        self._fails[username] = recent
        return len(recent) >= _MAX_FAILS

    def check_password(self, username: str, password: str) -> dict | None:
        username = username.strip().lower()
        if self.locked(username):
            return None
        r = self.db.conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
        # Hash even when the user doesn't exist, so timing doesn't reveal valid usernames.
        salt = r["salt"] if r else b"0" * 16
        ok = hmac.compare_digest(_hash(password, salt), r["pw_hash"] if r else b"")
        if not (r and ok and r["active"]):
            self._fails.setdefault(username, []).append(time.time())
            return None
        self._fails.pop(username, None)
        return {"username": r["username"], "name": r["name"], "role": r["role"]}

    def start_session(self, username: str) -> str:
        token = secrets.token_urlsafe(32)
        expires = datetime.now() + timedelta(hours=SESSION_HOURS)
        self.db.conn.execute("DELETE FROM sessions WHERE expires < ?", (datetime.now().isoformat(),))
        self.db.conn.execute("INSERT INTO sessions (token_hash, username, expires) VALUES (?, ?, ?)",
                             (_token_hash(token), username, expires.isoformat()))
        self.db.conn.commit()
        return token

    def session_user(self, token: str | None) -> dict | None:
        if not token:
            return None
        r = self.db.conn.execute(
            "SELECT u.username, u.name, u.role, u.active, s.expires FROM sessions s "
            "JOIN users u ON u.username = s.username WHERE s.token_hash = ?", (_token_hash(token),)).fetchone()
        if not r or not r["active"] or r["expires"] < datetime.now().isoformat():
            return None
        return {"username": r["username"], "name": r["name"], "role": r["role"]}

    def end_session(self, token: str | None) -> None:
        if token:
            self.db.conn.execute("DELETE FROM sessions WHERE token_hash = ?", (_token_hash(token),))
            self.db.conn.commit()

    def ensure_demo_users(self, accounts: list[dict]) -> None:
        """First start only: create the demo logins listed in catalog.DEMO_ACCOUNTS."""
        if self.count():
            return
        for a in accounts:
            self.create_user(a["username"], a["name"], a["role"], a["password"])


def describe(user: dict) -> dict:
    role = user["role"]
    return {**user, "role_label": ROLES[role]["label"], "home": ROLES[role]["home"],
            "permissions": sorted(PERMISSIONS[role])}
