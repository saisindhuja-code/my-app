// KitchenRecall front end: plain JavaScript, no build step.
// The server decides what each role may see; this file only shows the screens a role can use.
const $ = (id) => document.getElementById(id);
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const S = { me: null, st: null, week: 9, maxWeek: 9, weekday: "Fri", lang: "en", history: [], timers: [] };

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
const rupees = (n) => "₹" + Math.round(n).toLocaleString("en-IN");
const num = (n) => (n === null || n === undefined ? '<span class="na">—</span>' : esc(Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })));
const fmt = (text) => esc(text).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>"); // escape first, then **bold**
const badge = (s, label) => `<span class="badge b-${esc(s)}">${esc(label || s.replace("_", " "))}</span>`;
const has = (p) => {
  const perms = S.me?.permissions || [];
  return perms.includes(p) || (p === "prices" && perms.includes("money")) || (p === "stock.low" && perms.includes("stock"));
};

async function api(path, opts = {}) {
  if (opts.json) {
    opts = { ...opts, method: opts.method || "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(opts.json) };
  }
  const res = await fetch(path, opts);
  if (res.status === 401) { location.href = "/login"; throw new Error("Please log in"); }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail ? (typeof body.detail === "string" ? body.detail : "Check the form") : `Error ${res.status}`);
  return body;
}
const post = (path, json = {}) => api(path, { json });
const wk = () => `week=${S.week}`;

function evidenceHtml(list, n = 3) {
  return (list || []).slice(0, n).map((e) =>
    `<div class="quote">“${esc(e.note)}”<span class="meta">${esc(e.author)} · ${esc(e.day_label)}${e.time ? " " + esc(e.time) : ""}</span></div>`
  ).join("");
}
function alertsHtml(alerts) {
  if (!alerts.length) return `<div class="alert good">Nothing is running low right now.</div>`;
  return `<div class="alerts">${alerts.map((a) => `<div class="alert ${esc(a.level)}">${esc(a.text)}</div>`).join("")}</div>`;
}
function feedHtml(mems) {
  return mems.length
    ? `<ul class="feed">${mems.slice().reverse().map((e) => `<li>“${esc(e.note)}”<span class="meta">${esc(e.author)} · ${esc(e.day_label)} ${esc(e.time)} → ${esc(e.summary)}</span></li>`).join("")}</ul>`
    : `<p class="empty">Nothing remembered yet.</p>`;
}
function flash(el, text, ok = true) {
  el.className = "msg-line " + (ok ? "ok" : "err");
  el.textContent = text;
}

// -- screens ------------------------------------------------------------------------
// Each screen: who can open it (a permission), its title, and how to draw it.
const VIEWS = {
  overview: { perm: "money", icon: "🏠", title: "Today", sub: "Everything at a glance", draw: drawOverview },
  kitchen: { perm: "prep", icon: "🍳", title: "Kitchen today", sub: "What to prep and what memory says about today", draw: drawKitchen, owner: false },
  planner: { perm: "plan", icon: "📋", title: "Order planner", sub: "What to order, and why: from sales and the kitchen's memory", draw: drawPlanner },
  deliveries: { perm: "deliveries", icon: "🚚", title: "Today's deliveries", sub: "Weigh, check and receive what suppliers bring", draw: drawDeliveries },
  buy: { perm: "buy", icon: "🛒", title: "Buy list", sub: "Tomorrow's restock order, worked out from stock, sales and memory", draw: drawBuy },
  stock: { perm: "stock.low", icon: "📦", title: "Stock", sub: "What's in the kitchen now and what will run out today", draw: drawStock },
  orders: { perm: "orders.kitchen", icon: "🧾", title: "Orders", sub: "Customer orders today", draw: drawOrders },
  reservations: { perm: "reservations.view", icon: "📅", title: "Table bookings", sub: "The next 7 days", draw: drawReservations },
  sales: { perm: "sales", icon: "📈", title: "Sales & rush hours", sub: "When you're busy and what sells", draw: drawSales },
  suppliers: { perm: "suppliers", icon: "🤝", title: "Suppliers & ideas", sub: "Who to trust, and dishes worth adding", draw: drawSuppliers },
  memory: { perm: "memory", icon: "🧠", title: "Memory", sub: "What KitchenRecall has learned from the kitchen", draw: drawMemory },
  log: { perm: "notes", icon: "✍️", title: "Log something", sub: "Tell the memory what happened. It will use it next time.", draw: drawLog, owner: false },
  team: { perm: "team", icon: "👥", title: "Team & logins", sub: "Who can log in, and what they see", draw: drawTeam },
};
const ORDER = {
  owner: ["overview", "planner", "stock", "deliveries", "buy", "orders", "reservations", "sales", "suppliers", "memory", "team"],
  chef: ["kitchen", "orders", "stock", "reservations", "sales", "log"],
  worker: ["deliveries", "buy", "stock", "log"],
};
const visibleViews = () => (ORDER[S.me.role] || []).filter((v) => has(VIEWS[v].perm));

function buildNav() {
  $("nav").innerHTML = visibleViews().map((v) =>
    `<a href="#${v}" data-v="${v}"><span class="ico" aria-hidden="true">${VIEWS[v].icon}</span>${esc(VIEWS[v].title)}</a>`).join("");
}

async function route() {
  S.timers.forEach(clearInterval);
  S.timers = [];
  const allowed = visibleViews();
  let v = location.hash.slice(1);
  if (!allowed.includes(v)) { v = allowed.includes(S.me.home) ? S.me.home : allowed[0]; history.replaceState(null, "", "#" + v); }
  document.querySelectorAll("#nav a").forEach((a) => {
    if (a.dataset.v === v) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  const view = VIEWS[v];
  $("page-title").textContent = view.title;
  $("page-sub").textContent = view.sub;
  document.title = `${view.title} · KitchenRecall`;
  // A fresh box per visit: if an older screen finishes loading late, it fills a box no longer on the page.
  const el = document.createElement("div");
  el.className = "view-inner";
  el.innerHTML = `<p class="empty">Loading…</p>`;
  $("view").replaceChildren(el);
  try {
    await view.draw(el);
  } catch (e) {
    el.innerHTML = `<div class="alert bad">Couldn't load this screen: ${esc(e.message)}</div>`;
  }
}

function replayBanner() {
  if (S.week >= S.maxWeek || !has("replay")) return "";
  return `<div class="replay-banner"><span>Replay mode: memory only up to ${esc(S.st.as_of_label)}. Money and plans on this screen use that.</span>
    <button class="btn ghost small" type="button" data-back-today>Back to today</button></div>`;
}
function wireBanner(el) {
  el.querySelector("[data-back-today]")?.addEventListener("click", async () => { S.week = S.maxWeek; await loadState(); route(); });
}

// -- owner: today ---------------------------------------------------------------------
async function drawOverview(el) {
  const [orders, res, stock, lessons, mems, del, plan, pop] = await Promise.all([
    api("/api/orders"), api("/api/reservations?days=1"), api("/api/stock"), api(`/api/lessons?${wk()}`),
    api(`/api/memories?${wk()}&limit=6`), api("/api/deliveries"), api(`/api/plan?${wk()}&weekday=Fri`), api(`/api/popular?${wk()}`),
  ]);
  const covers = res.covers_by_day[S.st.today] || 0;
  const pending = del.rows.filter((r) => r.status === "pending");
  const live = orders.counts.new + orders.counts.cooking + orders.counts.ready;
  const change = pop.prev_revenue ? Math.round((pop.revenue - pop.prev_revenue) / pop.prev_revenue * 100) : null;
  el.innerHTML = `${replayBanner()}
    <div class="tiles">
      <div class="tile accent"><div class="label">Sales today (till ${esc(S.st.clock)})</div><div class="value">${rupees(orders.sales_today)}</div><div class="sub">${orders.orders.length - orders.counts.cancelled} orders · ${live} in the kitchen now</div></div>
      <div class="tile"><div class="label">Last week's sales</div><div class="value">${rupees(pop.revenue)}</div><div class="sub">${esc(pop.week)}${change !== null ? ` · ${change >= 0 ? "+" : ""}${change}% vs week before` : ""}</div></div>
      <div class="tile"><div class="label">Booked covers today</div><div class="value">${covers}</div><div class="sub">of ${res.seats} seats</div></div>
      <div class="tile"><div class="label">Deliveries not in yet</div><div class="value">${pending.length}</div><div class="sub">${pending.map((r) => esc(r.ingredient_name)).join(", ") || "All received"}</div></div>
    </div>
    <div class="grid2">
      <div class="col">
        <section class="card"><div class="card-head"><h2>Needs attention</h2><a href="#stock" class="small">Stock →</a></div>${alertsHtml(stock.alerts)}</section>
        <section class="card">
          <div class="card-head"><div><h2>Friday's order</h2><p class="muted">For ${esc(plan.target_label)}</p></div><a href="#planner" class="small">Open the planner →</a></div>
          <div class="headline">${plan.event ? `<span class="event-tag">${esc(plan.event.label)}</span>` : ""}${esc(plan.headline)}</div>
          ${plan.lines.filter((l) => l.reasons.length).slice(0, 2).map((l) => `<div class="why"><div class="why-text">${esc(l.name)}: ${esc(l.reasons[0].text)}</div>${l.reasons[0].money ? `<div class="why-money">${esc(l.reasons[0].money)}</div>` : ""}${evidenceHtml(l.reasons[0].evidence, 1)}</div>`).join("")}
        </section>
      </div>
      <div class="col">
        <section class="card"><div class="card-head"><h2>Top lessons</h2><a href="#memory" class="small">All →</a></div>
          ${lessons.lessons.length ? `<ol class="lessons">${lessons.lessons.slice(0, 3).map((x) => `<li>${esc(x.text)}</li>`).join("")}</ol>` : `<p class="empty">Nothing learned yet.</p>`}
        </section>
        <section class="card"><div class="card-head"><h2>Latest messages</h2></div>${feedHtml(mems.memories)}</section>
      </div>
    </div>`;
  wireBanner(el);
}

// -- owner: order planner (the replay demo) ---------------------------------------------
function replayCard() {
  const labels = ["Day 1"];
  for (let w = 1; w < S.maxWeek; w++) labels.push(`Wk ${w}`);
  labels.push("Today");
  const sub = S.week === 0 ? "Day 1: KitchenRecall has just been switched on and remembers nothing."
    : S.week >= S.maxWeek ? `Today. Remembers every kitchen message up to ${S.st.today_label}.`
      : `Replaying: remembers ${S.week} week${S.week > 1 ? "s" : ""}, up to ${S.st.as_of_label}.`;
  return `<section class="card replay" aria-label="Memory replay">
      <div class="replay-head"><div><div class="replay-title">Memory replay</div><div class="replay-sub">${esc(sub)}</div></div>
      <div class="replay-count"><span>${S.st.memory_count}</span> kitchen events remembered</div></div>
      <input type="range" id="week" min="0" max="${S.maxWeek}" step="1" value="${S.week}" aria-label="Weeks of memory">
      <div class="replay-ticks">${labels.map((l) => `<span>${esc(l)}</span>`).join("")}</div>
    </section>`;
}
function wireReplay(el, redraw) {
  let t = null;
  el.querySelector("#week").addEventListener("input", (e) => {
    S.week = Number(e.target.value);
    clearTimeout(t);
    t = setTimeout(async () => { await loadState(); redraw(); }, 150);
  });
}

async function drawPlanner(el) {
  el.innerHTML = `${replayCard()}
    <div class="grid2">
      <section class="card">
        <div class="card-head"><div><h2>What to order</h2><p class="muted" id="order-sub">…</p></div>
          <div class="days" role="tablist" aria-label="Day to order for">${WEEKDAYS.map((d) => `<button type="button" role="tab" data-day="${d}" aria-selected="${d === S.weekday}">${d}</button>`).join("")}</div></div>
        <div class="headline" id="headline">…</div>
        <div class="table-wrap"><table class="t order">
          <thead><tr><th>Item</th><th class="num" title="What was ordered last time on this day">Usual</th>
            <th class="num" title="A forecast from POS sales only, like billing software would make">Sales-only</th>
            <th class="num kr">KitchenRecall</th><th>Supplier</th><th class="num">Cost</th></tr></thead>
          <tbody id="order-rows"></tbody></table></div>
        <p class="footnote">Code does the maths. Memory gives the reasons. Click a row to see the kitchen messages behind it.</p>
      </section>
      <section class="card">
        <div class="card-head"><div><h2>Monday message</h2><p class="muted" id="brief-sub">Last week in plain words</p></div>
          <div class="toolbar">
            <select id="lang" aria-label="Language">
              ${[["en", "English"], ["hinglish", "Hinglish"], ["hi", "हिन्दी"], ["kn", "ಕನ್ನಡ"]].map(([v, l]) => `<option value="${v}" ${v === S.lang ? "selected" : ""}>${l}</option>`).join("")}
            </select>
            <button class="btn ghost" id="speak" type="button">Read aloud</button>
          </div></div>
        <div class="bubble" id="brief-text">…</div>
        <p class="footnote" id="brief-note"></p>
      </section>
    </div>`;
  wireReplay(el, () => drawPlanner(el));
  el.querySelectorAll(".days button").forEach((b) => b.addEventListener("click", () => {
    S.weekday = b.dataset.day;
    el.querySelectorAll(".days button").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
    loadPlan();
  }));
  el.querySelector("#lang").addEventListener("change", (e) => { S.lang = e.target.value; loadBrief(); });
  el.querySelector("#speak").addEventListener("click", () => {
    if (!("speechSynthesis" in window)) return alert("This browser cannot read aloud.");
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance($("brief-text").textContent.replace(/₹/g, "rupees "));
    u.lang = { en: "en-IN", hinglish: "en-IN", hi: "hi-IN", kn: "kn-IN" }[S.lang] || "en-IN";
    u.rate = 0.95;
    speechSynthesis.speak(u);
  });
  await Promise.all([loadPlan(), loadBrief()]);
}

async function loadPlan() {
  const p = await api(`/api/plan?${wk()}&weekday=${S.weekday}`);
  $("order-sub").innerHTML = `For <b>${esc(p.target_label)}</b>` + (p.memory_used ? ` · using ${p.memory_events} remembered kitchen events` : " · no memory yet");
  $("headline").innerHTML = (p.event ? `<span class="event-tag">${esc(p.event.label)}</span>` : "") + esc(p.headline);
  const rows = p.lines.map((l, i) => {
    const why = l.reasons.length + l.warnings.length;
    const changed = l.usual !== null && l.recommended !== l.usual && l.reasons.length;
    const supChanged = l.usual_supplier && l.usual_supplier !== l.supplier.code;
    const whyHtml = l.reasons.map((r) => `<div class="why"><div class="why-text">${esc(r.text)}</div>${r.money ? `<div class="why-money">${esc(r.money)}</div>` : ""}${evidenceHtml(r.evidence, 4)}</div>`).join("") +
      l.warnings.map((w) => `<div class="why"><div class="why-text warn">${esc(w.text)}</div>${evidenceHtml(w.evidence, 4)}</div>`).join("");
    return `<tr class="row ${changed ? "changed" : ""}" data-i="${i}">
        <td><span class="${why ? "has-why" : ""}">${esc(l.name)}</span></td>
        <td class="num">${num(l.usual)}${l.usual !== null ? " " + esc(l.unit) : ""}</td>
        <td class="num">${num(l.sales_only)} ${esc(l.unit)}</td>
        <td class="num kr">${num(l.recommended)} ${esc(l.unit)}</td>
        <td class="${supChanged ? "sup-changed" : ""}">${esc(l.supplier.name)}<div class="muted">₹${esc(l.supplier.price)}/${esc(l.unit)}</div></td>
        <td class="num">${rupees(l.cost)}</td>
      </tr>` + (why ? `<tr class="why-row" data-for="${i}" hidden><td colspan="6">${whyHtml}</td></tr>` : "");
  }).join("");
  $("order-rows").innerHTML = rows + `<tr><td colspan="5" class="num"><b>Total</b></td><td class="num"><b>${rupees(p.total_cost)}</b></td></tr>`;
  $("order-rows").querySelectorAll("tr.row").forEach((tr) => tr.addEventListener("click", () => {
    const detail = $("order-rows").querySelector(`tr.why-row[data-for="${tr.dataset.i}"]`);
    if (!detail) return;
    detail.hidden = !detail.hidden;
    tr.classList.toggle("open", !detail.hidden);
  }));
  const first = $("order-rows").querySelector("tr.row.changed") || $("order-rows").querySelector("tr.row .has-why")?.closest("tr");
  if (first) first.click();
}

async function loadBrief() {
  $("brief-text").textContent = "Writing…";
  const b = await api(`/api/brief?${wk()}&lang=${S.lang}`);
  $("brief-text").textContent = b.text;
  $("brief-sub").textContent = b.facts ? `Week of ${b.facts.label}` : "Last week in plain words";
  const notes = [];
  if (b.written_by === "llm") notes.push("Worded by AI. Every number was checked against the facts.");
  if (b.note) notes.push(b.note);
  $("brief-note").textContent = notes.join(" ");
}

// -- stock ------------------------------------------------------------------------------
async function drawStock(el) {
  const full = has("stock");
  const [s, usage] = await Promise.all([api("/api/stock"), full && has("usage") ? api(`/api/usage?${wk()}`) : null]);
  const statusLabel = { ok: "OK", tight: "Tight", short: "Will run out", waiting: "Waiting for delivery" };
  const rows = s.rows.map((r) => full
    ? `<tr><td>${esc(r.name)}</td><td class="num">${num(r.opening)}</td><td class="num">${num(r.received)}</td><td class="num">${r.pending ? num(r.pending) : "—"}</td>
        <td class="num">${num(r.used)}</td><td class="num">${r.wasted ? num(r.wasted) : "—"}</td><td class="num"><b>${num(r.left)}</b> ${esc(r.unit)}</td>
        <td class="num">${num(r.need_rest_of_day)}</td><td>${badge(r.status, statusLabel[r.status])}${r.runout ? `<div class="small muted">runs out ~${esc(r.runout)}</div>` : ""}${r.days_cover !== null ? `<div class="small muted">${r.days_cover} days left</div>` : ""}</td></tr>`
    : `<tr><td>${esc(r.name)}</td><td class="num"><b>${num(r.left)}</b> ${esc(r.unit)}</td><td class="num">${r.pending ? num(r.pending) : "—"}</td>
        <td>${badge(r.status, statusLabel[r.status])}${r.runout ? `<div class="small muted">runs out ~${esc(r.runout)}</div>` : ""}${r.days_cover !== null ? `<div class="small muted">${r.days_cover} days left</div>` : ""}</td></tr>`).join("");
  el.innerHTML = `
    <section class="card"><div class="card-head"><div><h2>Alerts</h2><p class="muted">At ${esc(s.now)} · about ${s.rest_of_day_pct}% of today's sales are still to come</p></div></div>${alertsHtml(s.alerts)}</section>
    <section class="card">
      <div class="card-head"><div><h2>${full ? "Stock right now" : "Low or waiting"}</h2><p class="muted">${full ? "Opening count + received − used by today's orders − thrown away" : "Only items that need buying or checking"}</p></div></div>
      ${s.rows.length ? `<div class="table-wrap"><table class="t"><thead><tr>${full
        ? `<th>Item</th><th class="num">Opening</th><th class="num">Received</th><th class="num">To arrive</th><th class="num">Used</th><th class="num">Thrown</th><th class="num">Left</th><th class="num">Rest of today needs</th><th>Status</th>`
        : `<th>Item</th><th class="num">Left</th><th class="num">To arrive</th><th>Status</th>`}</tr></thead><tbody>${rows}</tbody></table></div>`
        : `<p class="empty">Nothing is low right now.</p>`}
    </section>
    ${usage ? usageCard(usage) : ""}`;
}

function usageCard(u) {
  const rows = u.ingredients.map((r) => {
    const max = Math.max(...r.by_weekday, 0.01);
    const top = r.by_weekday.indexOf(Math.max(...r.by_weekday));
    return `<tr><td>${esc(r.name)}${r.note ? `<div class="small muted" style="max-width:340px">${esc(r.note)}</div>` : ""}</td>
      <td class="num">${num(r.per_day)} ${esc(r.unit)}</td><td class="num">${r.demand_per_day > r.per_day ? num(r.demand_per_day) : "—"}</td>
      <td class="num">${r.wasted ? num(r.wasted) : "—"}</td><td class="num">${r.lunch_pct}% / ${100 - r.lunch_pct}%</td>
      <td style="min-width:150px"><div class="wbars" title="Average use by weekday">${r.by_weekday.map((v, i) => `<span class="${i === top ? "top" : ""}" style="height:${Math.max(4, v / max * 100)}%" title="${WEEKDAYS[i]}: ${v} ${esc(r.unit)}"></span>`).join("")}</div>
        <div class="wlabels">${WEEKDAYS.map((d) => `<span>${d[0]}</span>`).join("")}</div></td>
      <td style="min-width:110px"><div class="wbars" title="Use per week since March">${r.weekly.map((v, i, a) => `<span class="${i === a.length - 1 ? "top" : ""}" style="height:${Math.max(4, v / Math.max(...a) * 100)}%" title="Week ${i + 1}: ${v} ${esc(r.unit)}"></span>`).join("")}</div></td></tr>`;
  }).join("");
  return `<section class="card"><div class="card-head"><div><h2>How much you use, and when</h2><p class="muted">${esc(u.label)} · from sales, recipes and memory</p></div></div>
    <div class="table-wrap"><table class="t"><thead><tr><th>Item</th><th class="num">Used a day</th><th class="num" title="Counting orders turned away when it ran out">Real demand</th><th class="num">Thrown away</th><th class="num">Lunch / dinner</th><th>By weekday</th><th>Weekly trend</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="footnote">"Real demand" adds the orders the kitchen had to turn away. The POS never sees those; memory does.</p></section>`;
}

// -- deliveries and receiving ------------------------------------------------------------
async function drawDeliveries(el) {
  const d = await api("/api/deliveries");
  const money = has("prices");
  const pending = d.rows.filter((r) => r.status === "pending");
  const bySup = {};
  d.rows.forEach((r) => { (bySup[r.supplier_name] ||= []).push(r); });
  el.innerHTML = `
    ${pending.length ? `<div class="alert warn">${pending.length} item${pending.length > 1 ? "s" : ""} not received yet: ${pending.map((r) => `${esc(r.ingredient_name)} from ${esc(r.supplier_name)} (due ${esc(r.due)})`).join(", ")}.</div>` : `<div class="alert good">Everything for today has been received.</div>`}
    ${Object.entries(bySup).map(([sup, rows]) => `
      <section class="card"><div class="card-head"><div><h2>${esc(sup)}</h2><p class="muted">Due ${esc(rows[0].due)}</p></div></div>
        <div class="table-wrap"><table class="t"><thead><tr><th>Item</th><th class="num">Ordered</th>${money ? `<th class="num">Rate</th>` : ""}<th>Status</th><th>Check</th><th></th></tr></thead><tbody>
        ${rows.map((r) => `<tr>
          <td>${esc(r.ingredient_name)}</td><td class="num">${num(r.qty)} ${esc(r.unit)}</td>${money ? `<td class="num">₹${num(r.price)}</td>` : ""}
          <td>${r.status === "received"
            ? `${badge("received")} <div class="small muted">at ${esc(r.arrived)} · weighed ${num(r.received_qty)} of ${num(r.billed_qty)} ${esc(r.unit)}${r.quality && r.quality !== "good" ? ` · quality ${esc(r.quality)}` : ""}</div>`
            : badge("pending")}</td>
          <td class="small">${r.checks.map((c) => `⚠ ${esc(c)}`).join("<br>") || "—"}</td>
          <td>${r.status === "pending" ? `<button class="btn accent small" type="button" data-recv="${r.id}">Receive</button>` : ""}</td></tr>`).join("")}
        </tbody></table></div></section>`).join("")}
    <p class="footnote">Short, late or bad deliveries are saved to memory automatically, so the next order and supplier choice take them into account.</p>`;
  el.querySelectorAll("[data-recv]").forEach((b) => b.addEventListener("click", () => openReceive(d.rows.find((r) => r.id === Number(b.dataset.recv)), () => drawDeliveries(el))));
}

function openReceive(r, done) {
  const dlg = $("recv-dialog");
  $("recv-title").textContent = `Receive ${r.ingredient_name} from ${r.supplier_name}`;
  $("recv-checks").innerHTML = r.checks.map((c) => `⚠ ${esc(c)}`).join("<br>") || `Ordered ${esc(r.qty)} ${esc(r.unit)}, due ${esc(r.due)}.`;
  $("recv-billed").value = r.qty;
  $("recv-received").value = r.qty;
  $("recv-arrived").value = S.st.clock;
  $("recv-quality").value = "good";
  $("recv-note").value = "";
  $("recv-msg").textContent = "";
  dlg.onclose = null;
  $("recv-form").onsubmit = async (e) => {
    if (e.submitter?.value === "cancel") return;
    e.preventDefault();
    try {
      const out = await post(`/api/deliveries/${r.id}/receive`, {
        billed_qty: Number($("recv-billed").value), received_qty: Number($("recv-received").value),
        arrived: $("recv-arrived").value, quality: $("recv-quality").value, note: $("recv-note").value,
      });
      dlg.close();
      await done();
      const remembered = out.remembered.map((m) => m.summary);
      if (remembered.length) toast("Saved to memory: " + remembered.join(" "));
      else toast("Received. Nothing wrong, nothing to remember.");
    } catch (err) {
      flash($("recv-msg"), err.message, false);
    }
  };
  dlg.showModal();
}

function toast(text) {
  const t = document.createElement("div");
  t.className = "alert good";
  t.style.cssText = "position:fixed;left:50%;transform:translateX(-50%);bottom:24px;z-index:60;max-width:560px;box-shadow:0 6px 20px rgba(0,0,0,.15)";
  t.textContent = text;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 5000);
}

// -- tomorrow's buy list -----------------------------------------------------------------
async function drawBuy(el) {
  const b = await api("/api/buy-list");
  const lines = b.lines.filter((l) => l.qty > 0);
  el.innerHTML = `
    <section class="card">
      <div class="card-head"><div><h2>Buy for ${esc(b.target_label)}${b.event ? ` · ${esc(b.event)}` : ""}</h2>
        <p class="muted">Tomorrow's need, minus what will still be in stock tonight (for things that keep)</p></div>
        <div class="toolbar">${b.placed ? badge("received", "Order sent") : `<button class="btn accent" id="place" type="button">Mark as ordered</button>`}</div></div>
      <div class="table-wrap"><table class="t"><thead><tr><th>Item</th><th class="num">Needed</th><th class="num">In stock</th><th class="num">Buy</th><th>From</th><th class="num">Rate</th><th class="num">Cost</th></tr></thead><tbody>
        ${b.lines.map((l) => `<tr class="${l.qty > 0 ? "" : "dim"}"><td>${esc(l.name)}${l.why.map((w) => `<div class="small muted" style="max-width:380px">${esc(w)}</div>`).join("")}${l.checks.map((c) => `<div class="small" style="color:var(--warn);max-width:380px">⚠ ${esc(c)}</div>`).join("")}</td>
          <td class="num">${num(l.need)} ${esc(l.unit)}</td><td class="num">${l.in_stock ? num(l.in_stock) : "—"}</td><td class="num"><b>${l.qty > 0 ? `${num(l.qty)} ${esc(l.unit)}` : "none"}</b></td>
          <td>${esc(l.supplier_name)}</td><td class="num">₹${num(l.price)}</td><td class="num">${l.qty > 0 ? rupees(l.cost) : "—"}</td></tr>`).join("")}
        <tr><td colspan="6" class="num"><b>Total</b></td><td class="num"><b>${rupees(b.total)}</b></td></tr>
      </tbody></table></div>
      <div class="msg-line" id="place-msg"></div>
    </section>
    <section class="card"><div class="card-head"><div><h2>Messages for suppliers</h2><p class="muted">Copy, or open in WhatsApp</p></div></div>
      <div class="cards">${b.messages.map((m, i) => `<div class="wa"><b>${esc(m.supplier_name)}</b><span>${esc(m.text)}</span>
        <div class="toolbar"><button class="btn ghost small" type="button" data-copy="${i}">Copy</button>
        <a class="btn ghost small" href="https://wa.me/?text=${encodeURIComponent(m.text)}" target="_blank" rel="noopener noreferrer">Open WhatsApp</a></div></div>`).join("") || `<p class="empty">Nothing to order.</p>`}</div>
    </section>`;
  el.querySelectorAll("[data-copy]").forEach((btn) => btn.addEventListener("click", async () => {
    await navigator.clipboard.writeText(b.messages[Number(btn.dataset.copy)].text);
    btn.textContent = "Copied ✓";
  }));
  el.querySelector("#place")?.addEventListener("click", async () => {
    try {
      const out = await post("/api/buy-list/place");
      toast(`${out.placed} items marked as ordered for ${b.target_label}.`);
      drawBuy(el);
    } catch (e) { flash($("place-msg"), e.message, false); }
  });
  if (!lines.length) el.querySelector(".card").insertAdjacentHTML("beforeend", `<p class="empty">Nothing needs buying for tomorrow.</p>`);
}

// -- orders ------------------------------------------------------------------------------
async function drawOrders(el) {
  const o = await api("/api/orders");
  const canTake = has("orders.take");
  const money = has("money");
  const next = { new: ["cooking", "Start cooking"], cooking: ["ready", "Ready"], ready: canTake ? ["served", "Served"] : null };
  const ticket = (x) => `<div class="ticket"><div class="top"><span>#${x.id} · ${esc(x.time)}</span><span>${esc(x.channel)}${x.table_no ? " · " + esc(x.table_no) : ""}</span></div>
    <ul>${x.lines.map((l) => `<li>${l.qty} × ${esc(l.name)}</li>`).join("")}</ul>${x.note ? `<div class="small muted">${esc(x.note)}</div>` : ""}
    <div class="toolbar">${next[x.status] ? `<button class="btn small" type="button" data-st="${next[x.status][0]}" data-id="${x.id}">${next[x.status][1]}</button>` : ""}
    ${canTake && ["new", "cooking"].includes(x.status) ? `<button class="btn danger small" type="button" data-st="cancelled" data-id="${x.id}">Cancel</button>` : ""}
    ${money ? `<span class="small muted">${rupees(x.total)}</span>` : ""}</div></div>`;
  const lane = (st, title) => {
    const xs = o.orders.filter((x) => x.status === st).reverse();
    return `<div class="lane"><h3>${esc(title)} <span class="muted">${xs.length}</span></h3>${xs.map(ticket).join("") || `<p class="empty small">None</p>`}</div>`;
  };
  const done = o.orders.filter((x) => ["served", "cancelled"].includes(x.status));
  el.innerHTML = `
    ${canTake ? `<section class="card"><div class="card-head"><div><h2>New order</h2><p class="muted">Counts as a sale straight away, and uses up stock</p></div></div>
      <div class="form" style="grid-template-columns:repeat(auto-fit,minmax(140px,1fr));margin-bottom:10px">
        <label>Channel<select id="o-channel"><option value="dine-in">Dine-in</option><option value="takeaway">Takeaway</option><option value="swiggy">Swiggy</option><option value="zomato">Zomato</option></select></label>
        <label>Table<input type="text" id="o-table" maxlength="10" placeholder="T4"></label>
        <label class="wide">Note<input type="text" id="o-note" maxlength="200" placeholder="Less spicy"></label></div>
      <div class="menu-grid">${o.menu.map((m) => `<div class="menu-item"><span>${esc(m.name)}${money ? `<div class="small muted">${rupees(m.price)}</div>` : ""}</span>
        <span class="stepper"><button type="button" data-dec="${m.dish}" aria-label="One less">−</button><span id="q-${m.dish}">0</span><button type="button" data-inc="${m.dish}" aria-label="One more">+</button></span></div>`).join("")}</div>
      <div class="toolbar" style="margin-top:10px"><button class="btn accent" id="o-send" type="button">Send to kitchen</button><span id="o-total" class="muted"></span></div>
      <div class="msg-line" id="o-msg"></div></section>` : ""}
    <div class="board">${lane("new", "New")}${lane("cooking", "Cooking")}${lane("ready", "Ready")}</div>
    <section class="card"><div class="card-head"><h2>Served & cancelled today <span class="muted">${done.length}</span></h2>${money ? `<span class="muted">Sales today: <b>${rupees(o.sales_today)}</b></span>` : ""}</div>
      <details><summary class="muted">Show</summary><div class="table-wrap"><table class="t"><tbody>${done.map((x) => `<tr class="${x.status === "cancelled" ? "dim" : ""}"><td>#${x.id}</td><td>${esc(x.time)}</td><td>${esc(x.channel)} ${esc(x.table_no)}</td><td>${x.lines.map((l) => `${l.qty} × ${esc(l.name)}`).join(", ")}</td><td>${badge(x.status)}</td>${money ? `<td class="num">${rupees(x.total)}</td>` : ""}</tr>`).join("")}</tbody></table></div></details></section>`;
  el.querySelectorAll("[data-st]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try { await post(`/api/orders/${b.dataset.id}/status`, { status: b.dataset.st }); drawOrders(el); } catch (e) { toast(e.message); b.disabled = false; }
  }));
  if (canTake) {
    const cart = {};
    const price = Object.fromEntries(o.menu.map((m) => [m.dish, m.price || 0]));
    const upd = () => {
      o.menu.forEach((m) => { $(`q-${m.dish}`).textContent = cart[m.dish] || 0; });
      const total = Object.entries(cart).reduce((s, [d, q]) => s + price[d] * q, 0);
      $("o-total").textContent = total ? `Total ${rupees(total)}` : "";
    };
    el.querySelectorAll("[data-inc]").forEach((b) => b.addEventListener("click", () => { cart[b.dataset.inc] = Math.min(50, (cart[b.dataset.inc] || 0) + 1); upd(); }));
    el.querySelectorAll("[data-dec]").forEach((b) => b.addEventListener("click", () => { cart[b.dataset.dec] = Math.max(0, (cart[b.dataset.dec] || 0) - 1); upd(); }));
    $("o-send").addEventListener("click", async () => {
      try {
        await post("/api/orders", { channel: $("o-channel").value, table_no: $("o-table").value, items: cart, note: $("o-note").value });
        toast("Order sent to the kitchen.");
        drawOrders(el);
      } catch (e) { flash($("o-msg"), e.message, false); }
    });
  }
  S.timers.push(setInterval(() => { if (!document.querySelector("dialog[open]") && !canTake) drawOrders(el); }, 20000));
}

// -- reservations --------------------------------------------------------------------------
async function drawReservations(el) {
  const r = await api("/api/reservations?days=7");
  const edit = has("reservations.edit");
  const days = {};
  r.rows.forEach((x) => { (days[x.day] ||= []).push(x); });
  const label = (iso) => new Date(iso + "T00:00").toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
  const actions = { booked: [["seated", "Seat"], ["no_show", "No-show"], ["cancelled", "Cancel"]], seated: [["done", "Done"]] };
  el.innerHTML = `
    ${edit ? `<section class="card"><div class="card-head"><h2>New booking</h2></div>
      <form class="form" id="res-form">
        <label>Date<input type="date" id="r-day" min="${S.st.today}" value="${S.st.today}" required></label>
        <label>Time<input type="time" id="r-time" min="11:00" max="23:00" value="20:00" required></label>
        <label>Name<input type="text" id="r-name" maxlength="60" required></label>
        <label>Phone<input type="tel" id="r-phone" maxlength="20"></label>
        <label>People<input type="number" id="r-party" min="1" max="${r.seats}" value="2" required></label>
        <label>Table<input type="text" id="r-table" maxlength="20" placeholder="T3"></label>
        <label class="wide">Notes<input type="text" id="r-notes" maxlength="200" placeholder="Birthday, window seat…"></label>
        <div class="toolbar wide"><button class="btn accent">Add booking</button><span class="msg-line" id="r-msg"></span></div>
      </form></section>` : `<div class="alert info">Bookings feed your prep: covers below are on top of walk-ins.</div>`}
    ${Object.keys(days).length ? Object.entries(days).map(([day, xs]) => `
      <section class="card"><div class="card-head"><h2>${esc(label(day))}${day === S.st.today ? " · today" : ""}</h2><span class="muted">${r.covers_by_day[day] || 0} covers booked of ${r.seats} seats</span></div>
        <div class="table-wrap"><table class="t"><thead><tr><th>Time</th><th>Name</th>${edit ? "<th>Phone</th>" : ""}<th class="num">People</th><th>Table</th><th>Notes</th><th>Status</th>${edit ? "<th></th>" : ""}</tr></thead><tbody>
        ${xs.map((x) => `<tr class="${["cancelled", "no_show"].includes(x.status) ? "dim" : ""}"><td>${esc(x.time)}</td><td>${esc(x.name)}</td>${edit ? `<td>${esc(x.phone || "")}</td>` : ""}
          <td class="num">${x.party}</td><td>${esc(x.table_no)}</td><td>${esc(x.notes)}</td><td>${badge(x.status)}</td>
          ${edit ? `<td class="toolbar">${(actions[x.status] || []).map(([s, l]) => `<button class="btn ghost small" type="button" data-res="${x.id}" data-st="${s}">${l}</button>`).join("")}</td>` : ""}</tr>`).join("")}
        </tbody></table></div></section>`).join("") : `<p class="empty">No bookings this week.</p>`}`;
  el.querySelectorAll("[data-res]").forEach((b) => b.addEventListener("click", async () => {
    await post(`/api/reservations/${b.dataset.res}/status`, { status: b.dataset.st });
    drawReservations(el);
  }));
  el.querySelector("#res-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await post("/api/reservations", { day: $("r-day").value, time: $("r-time").value, name: $("r-name").value, phone: $("r-phone").value,
        party: Number($("r-party").value), table_no: $("r-table").value, notes: $("r-notes").value });
      toast("Booking added.");
      drawReservations(el);
    } catch (err) { flash($("r-msg"), err.message, false); }
  });
}

// -- sales & rush hours ---------------------------------------------------------------------
async function drawSales(el) {
  const [rush, pop] = await Promise.all([api(`/api/rush?${wk()}`), api(`/api/popular?${wk()}`)]);
  const money = has("money");
  const cols = rush.hours.length;
  const heat = `<div class="heat" style="grid-template-columns:44px repeat(${cols},minmax(26px,1fr))">
    <span></span>${rush.hour_labels.map((h) => `<span class="h">${esc(h)}</span>`).join("")}
    ${rush.grid.map((row, d) => `<span class="d">${esc(rush.days[d])}</span>${row.map((v, i) => {
      const a = rush.max ? v / rush.max : 0;
      return `<span class="c ${a > 0.55 ? "hot" : ""}" style="background:rgba(194,65,12,${(0.06 + a * 0.94).toFixed(2)})" title="${esc(rush.days[d])} ${esc(rush.hour_labels[i])}: ${v} plates on average">${v >= 1 ? Math.round(v) : ""}</span>`;
    }).join("")}`).join("")}
    <span class="d">Today</span>${rush.today.map((v) => `<span class="c" style="background:#eef2ff">${v || ""}</span>`).join("")}
  </div>`;
  const maxShare = Math.max(...pop.dishes.map((d) => d.share_pct), 1);
  el.innerHTML = `${replayBanner()}
    <div class="tiles">
      <div class="tile accent"><div class="label">Busiest hour</div><div class="value">${esc(rush.dinner_peak.label)}</div><div class="sub">about ${rush.dinner_peak.plates} plates in that hour</div></div>
      <div class="tile"><div class="label">Lunch peak</div><div class="value">${esc(rush.lunch_peak.label)}</div><div class="sub">about ${rush.lunch_peak.plates} plates</div></div>
      <div class="tile"><div class="label">Top dish last week</div><div class="value" style="font-size:18px">${esc(pop.dishes[0].name)}</div><div class="sub">${pop.dishes[0].plates} plates · ${pop.dishes[0].share_pct}% of all plates</div></div>
      ${money ? `<div class="tile"><div class="label">Last week's sales</div><div class="value">${rupees(pop.revenue)}</div><div class="sub">week before: ${rupees(pop.prev_revenue)}</div></div>` : ""}
    </div>
    <section class="card"><div class="card-head"><div><h2>Rush hours</h2><p class="muted">${esc(rush.label)}. Darker = busier.</p></div></div>
      <div class="table-wrap">${heat}</div>
      <p class="footnote">Plan staff and prep for the dark cells. Top 5: ${rush.peaks.map((p) => `${esc(p.label)} (${p.plates})`).join(", ")}.</p></section>
    <div class="grid2 even">
      <section class="card"><div class="card-head"><div><h2>Popular dishes</h2><p class="muted">${esc(pop.week)}, against the week before</p></div></div>
        <table class="t"><thead><tr><th>Dish</th><th class="num">Plates</th><th class="num">Change</th><th>Share</th>${money ? `<th class="num">Sales</th>` : ""}<th>Best day</th></tr></thead><tbody>
        ${pop.dishes.map((d) => `<tr><td>${esc(d.name)}</td><td class="num">${d.plates}</td><td class="num">${d.change_pct === null ? "—" : `${d.change_pct > 0 ? "+" : ""}${d.change_pct}%`}</td>
          <td style="min-width:90px"><div class="bar"><span style="width:${d.share_pct / maxShare * 100}%"></span></div></td>${money ? `<td class="num">${rupees(d.revenue)}</td>` : ""}<td>${esc(d.best_day)}</td></tr>`).join("")}
        </tbody></table></section>
      <section class="card"><div class="card-head"><div><h2>Ingredients used</h2><p class="muted">Same week, from recipes × plates</p></div></div>
        <table class="t"><thead><tr><th>Ingredient</th><th class="num">Used</th><th class="num">Week before</th><th class="num">Change</th></tr></thead><tbody>
        ${pop.ingredients.map((i) => `<tr><td>${esc(i.name)}</td><td class="num">${num(i.used)} ${esc(i.unit)}</td><td class="num">${num(i.prev)}</td><td class="num">${i.change_pct === null ? "—" : `${i.change_pct > 0 ? "+" : ""}${i.change_pct}%`}</td></tr>`).join("")}
        </tbody></table></section>
    </div>`;
  wireBanner(el);
}

// -- suppliers & dish ideas -------------------------------------------------------------------
async function drawSuppliers(el) {
  const [sc, ideas] = await Promise.all([api(`/api/suppliers?${wk()}`), api(`/api/ideas?${wk()}`)]);
  el.innerHTML = `${replayBanner()}
    <section class="card"><div class="card-head"><div><h2>Advice</h2><p class="muted">Worked out from bills and what the kitchen reported</p></div></div>
      ${sc.advice.length ? sc.advice.map((a) => `<div class="why" style="margin-bottom:12px"><div class="why-text">${esc(a.title)}</div><div>${esc(a.text)}</div>${evidenceHtml(a.evidence, 2)}</div>`).join("") : `<p class="empty">No advice yet.</p>`}
    </section>
    <section class="card"><div class="card-head"><div><h2>Supplier scorecard</h2><p class="muted">On time, full weight, good quality, steady price</p></div></div>
      <div class="cards">${sc.suppliers.map((s) => `<div class="card sup-card" style="box-shadow:none">
        <div class="card-head" style="margin-bottom:6px"><div><h3>${esc(s.name)}</h3><div class="small muted">${esc(s.supplies.join(", "))}</div></div>${badge(s.verdict)}</div>
        ${s.score === null ? `<p class="empty">${esc(s.summary)}</p>` : `<div class="score">${s.score}<span class="muted small"> / 100</span></div>
        <table class="t small"><tbody>
          <tr><td>On time</td><td class="num">${s.on_time_pct}%</td></tr>
          <tr><td>Short deliveries</td><td class="num">${s.short} (${s.short_pct}%)</td></tr>
          <tr><td>Quality complaints</td><td class="num">${s.quality}</td></tr>
          <tr><td>Price rises</td><td class="num">${s.price_changes}</td></tr>
          ${s.lost_to_short_rs ? `<tr><td>Paid for but not delivered</td><td class="num">${rupees(s.lost_to_short_rs)}</td></tr>` : ""}
        </tbody></table>
        <details><summary class="muted small">${s.evidence.length} kitchen messages</summary>${evidenceHtml(s.evidence, 6)}</details>`}
      </div>`).join("")}</div></section>
    <section class="card"><div class="card-head"><div><h2>Dishes worth adding</h2><p class="muted">Regional dishes ranked by what they'd do for this kitchen</p></div></div>
      <div class="cards">${ideas.ideas.map((i, n) => `<div class="card" style="box-shadow:none">
        <div class="card-head" style="margin-bottom:6px"><div><h3>${n === 0 ? "⭐ " : ""}${esc(i.name)}</h3><div class="small muted">${esc(i.region)}</div></div><b>${rupees(i.price)}</b></div>
        <div class="small">Food cost about ${rupees(i.food_cost)} a plate (${i.food_cost_pct}%)</div>
        ${i.reasons.map((r) => `<div class="small" style="margin-top:6px">✓ ${esc(r.text)}</div>${evidenceHtml(r.evidence, 1)}`).join("")}
        ${i.cautions.map((c) => `<div class="small" style="margin-top:6px;color:var(--warn)">⚠ ${esc(c)}</div>`).join("")}
        ${i.new_items.length ? `<div class="small muted" style="margin-top:6px">New to buy: ${esc(i.new_items.join(", "))}</div>` : ""}
      </div>`).join("")}</div>
      <p class="footnote">${esc(ideas.note)}</p></section>`;
  wireBanner(el);
}

// -- memory --------------------------------------------------------------------------------
async function drawMemory(el) {
  const [l, m] = await Promise.all([api(`/api/lessons?${wk()}`), api(`/api/memories?${wk()}&limit=20`)]);
  const hindsight = S.st.memory?.mode === "hindsight";
  el.innerHTML = `${replayCard()}
    <div class="grid2">
      <section class="card"><div class="card-head"><h2>What I've learned</h2>${hindsight ? `<button class="btn ghost small" id="reflect" type="button">Ask Hindsight to reflect</button>` : ""}</div>
        <div class="reflection" id="reflection" hidden></div>
        ${l.lessons.length ? `<ol class="lessons">${l.lessons.map((x) => `<li>${esc(x.text)}<details><summary>${x.evidence.length} kitchen message${x.evidence.length > 1 ? "s" : ""}</summary>${evidenceHtml(x.evidence, 6)}</details></li>`).join("")}</ol>`
          : `<p class="empty">Nothing learned yet. Move the replay slider, or tell me what happened today.</p>`}
      </section>
      <section class="card"><div class="card-head"><h2>Latest kitchen messages</h2></div>${feedHtml(m.memories)}</section>
    </div>`;
  wireReplay(el, () => drawMemory(el));
  el.querySelector("#reflect")?.addEventListener("click", async () => {
    const box = $("reflection");
    box.hidden = false;
    box.innerHTML = `<span class="label">HINDSIGHT REFLECT</span>Thinking over everything it remembers…`;
    try {
      const r = await api(`/api/lessons?${wk()}&reflect=true`);
      box.innerHTML = `<span class="label">HINDSIGHT REFLECT</span>${esc(r.reflection || "No reflection came back.")}`;
    } catch (e) { box.innerHTML = `<span class="label">HINDSIGHT REFLECT</span>${esc(e.message)}`; }
  });
}

// -- kitchen (chef home) ------------------------------------------------------------------------
async function drawKitchen(el) {
  const [p, mems] = await Promise.all([api("/api/prep"), api("/api/memories?limit=6")]);
  el.innerHTML = `
    ${p.event ? `<div class="alert info"><b>${esc(p.event)}</b>: expect more orders than usual.</div>` : ""}
    <div class="tiles">
      <div class="tile accent"><div class="label">Plates expected today</div><div class="value">${p.total_expected}</div><div class="sub">${p.dishes.reduce((s, d) => s + d.sold, 0)} sold so far</div></div>
      <div class="tile"><div class="label">Busiest hour</div><div class="value">${esc(p.peak)}</div><div class="sub">from the last 4 ${esc(p.label.split(" ")[0])}days</div></div>
      <div class="tile"><div class="label">Booked covers</div><div class="value">${p.covers.lunch + p.covers.dinner}</div><div class="sub">${p.covers.lunch} lunch · ${p.covers.dinner} dinner</div></div>
    </div>
    <div class="grid2">
      <div class="col">
        <section class="card"><div class="card-head"><div><h2>Prep plan</h2><p class="muted">${esc(p.label)} · expected plates from past ${esc(p.label.split(" ")[0])}days, counting orders turned away</p></div></div>
          <table class="t"><thead><tr><th>Dish</th><th class="num">Lunch</th><th class="num">Dinner</th><th class="num">Total</th><th>Sold so far</th></tr></thead><tbody>
          ${p.dishes.map((d) => `<tr><td>${esc(d.name)}</td><td class="num">${d.lunch}</td><td class="num">${d.dinner}</td><td class="num"><b>${d.expected}</b></td>
            <td style="min-width:120px"><div class="bar good"><span style="width:${Math.min(100, d.expected ? d.sold / d.expected * 100 : 0)}%"></span></div><span class="small muted">${d.sold} of ${d.expected}</span></td></tr>`).join("")}
          </tbody></table>
          <h3 style="margin-top:14px">Raw material for the day</h3>
          <p class="small">${p.prep.map((x) => `${esc(x.name)} ${esc(x.need)} ${esc(x.unit)}`).join(" · ")}</p></section>
        <section class="card"><div class="card-head"><h2>Stock alerts</h2><a class="small" href="#stock">All stock →</a></div>${alertsHtml(p.stock.alerts)}</section>
      </div>
      <div class="col">
        <section class="card"><div class="card-head"><h2>Bookings today</h2></div>
          ${p.bookings.length ? `<table class="t"><tbody>${p.bookings.map((b) => `<tr><td>${esc(b.time)}</td><td class="num">${b.party} people</td><td>${esc(b.table)}</td><td class="small">${esc(b.notes)}</td><td>${badge(b.status)}</td></tr>`).join("")}</tbody></table>` : `<p class="empty">No bookings.</p>`}</section>
        <section class="card"><div class="card-head"><h2>Memory says</h2></div>
          ${p.notes.length ? p.notes.map((n) => `<div class="why"><div class="why-text">${esc(n.item)}: ${esc(n.text)}</div>${evidenceHtml(n.evidence, 1)}</div>`).join("") : `<p class="empty">Nothing unusual remembered for this day.</p>`}
          <h3 style="margin-top:12px">Latest from the kitchen</h3>${feedHtml(mems.memories)}</section>
      </div>
    </div>`;
}

// -- quick logs (kitchen and stores) ---------------------------------------------------------------
const ING = [["chicken", "Chicken"], ["mutton", "Mutton"], ["paneer", "Paneer"], ["curd", "Curd"], ["cream", "Cream"], ["butter", "Butter"], ["onion", "Onion"], ["tomato", "Tomato"], ["mixed_veg", "Mixed veg"], ["rice", "Rice"]];
const SUP = [["Sri Lakshmi", "Sri Lakshmi Poultry"], ["Royal Chicken", "Royal Chicken Centre"], ["Sai Krishna", "Sai Krishna Dairy"], ["Fresh Farm", "Fresh Farm Traders"], ["Annapurna", "Annapurna Wholesale"]];
const opts = (list) => list.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join("");
const ingName = (v) => (ING.find((x) => x[0] === v) || [v, v])[1];

async function drawLog(el) {
  const chef = S.me.role === "chef";
  const forms = chef ? `
    <section class="card"><h2>Something ran out</h2><form class="form" data-log="runout" style="margin-top:10px">
      <label>What<select name="ing">${opts(ING)}</select></label><label>At<input type="time" name="time" value="${esc(S.st.clock)}" required></label>
      <label>Orders turned away<input type="number" name="n" min="0" max="200" value="0"></label><div class="toolbar"><button class="btn accent">Save</button></div></form></section>
    <section class="card"><h2>Thrown away</h2><form class="form" data-log="waste" style="margin-top:10px">
      <label>What<select name="ing">${opts(ING)}</select></label><label>How much (kg / L)<input type="number" name="qty" min="0.1" step="0.1" value="1" required></label>
      <label>Why<input type="text" name="why" maxlength="80" placeholder="Spoiled, made too much…"></label><div class="toolbar"><button class="btn accent">Save</button></div></form></section>`
    : `
    <section class="card"><h2>Late delivery</h2><form class="form" data-log="late" style="margin-top:10px">
      <label>Supplier<select name="sup">${opts(SUP)}</select></label><label>Arrived at<input type="time" name="time" value="${esc(S.st.clock)}" required></label>
      <div class="toolbar"><button class="btn accent">Save</button></div></form></section>
    <section class="card"><h2>Price changed</h2><form class="form" data-log="price" style="margin-top:10px">
      <label>Supplier<select name="sup">${opts(SUP)}</select></label><label>Item<select name="ing">${opts(ING)}</select></label>
      <label>Old rate ₹<input type="number" name="old" min="1" required></label><label>New rate ₹<input type="number" name="new" min="1" required></label>
      <div class="toolbar"><button class="btn accent">Save</button></div></form></section>
    <section class="card"><h2>Bad quality</h2><form class="form" data-log="quality" style="margin-top:10px">
      <label>Supplier<select name="sup">${opts(SUP)}</select></label><label>Item<select name="ing">${opts(ING)}</select></label>
      <label class="wide">What was wrong<input type="text" name="why" maxlength="120" placeholder="Smelled, sour, watery, 1 kg sent back…" required></label>
      <div class="toolbar"><button class="btn accent">Save</button></div></form></section>`;
  el.innerHTML = `<div class="grid2"><div class="col">${forms}
      <section class="card"><h2>Anything else</h2><p class="muted">Write it the way you'd say it: English, Hindi or Hinglish.</p>
        <form class="form" data-log="free" style="margin-top:10px"><label class="wide"><textarea name="text" rows="2" maxlength="500" required placeholder="${chef ? "Aaj baarish hai, delivery orders zyada" : "Sai Krishna paneer bill pe 3 kg, aaya 2.6 kg"}"></textarea></label>
        <div class="toolbar"><button class="btn accent">Save to memory</button></div></form></section>
      <div class="msg-line" id="log-msg"></div></div>
    <section class="card"><div class="card-head"><h2>Recent ${chef ? "kitchen" : "stores"} messages</h2></div><div id="log-feed"></div></section></div>`;
  const loadFeed = async () => { $("log-feed").innerHTML = feedHtml((await api("/api/memories?limit=12")).memories); };
  el.querySelectorAll("form[data-log]").forEach((f) => f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(f));
    const text = {
      runout: () => `${ingName(v.ing)} ran out at ${v.time}` + (Number(v.n) ? `, ${v.n} orders turned away` : ""),
      waste: () => `${v.qty} kg ${ingName(v.ing).toLowerCase()} thrown away` + (v.why ? `: ${v.why}` : ""),
      late: () => `${v.sup} came late, delivery arrived at ${v.time}`,
      price: () => `${v.sup} ${ingName(v.ing).toLowerCase()} price went from ${v.old} to ${v.new}`,
      quality: () => `${v.sup} ${ingName(v.ing).toLowerCase()} quality problem: ${v.why}`,
      free: () => v.text,
    }[f.dataset.log]();
    try {
      const r = await post("/api/remember", { text });
      flash($("log-msg"), `✓ Saved to memory: ${r.saved.summary}`);
      f.reset();
      loadFeed();
    } catch (err) { flash($("log-msg"), err.message, false); }
  }));
  await loadFeed();
}

// -- team (owner) ----------------------------------------------------------------------------------
async function drawTeam(el) {
  const t = await api("/api/team");
  el.innerHTML = `
    <section class="card"><div class="card-head"><div><h2>Logins</h2><p class="muted">Owner sees everything. Kitchen sees prep, orders, stock and rush hours, never money. Purchase & stores sees deliveries, the buy list and low stock only.</p></div></div>
      <table class="t"><thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Status</th><th></th></tr></thead><tbody>
      ${t.users.map((u) => `<tr class="${u.active ? "" : "dim"}"><td>${esc(u.name)}</td><td>${esc(u.username)}</td><td>${esc(t.roles[u.role])}</td><td>${u.active ? badge("ok", "Active") : badge("cancelled", "Off")}</td>
        <td class="toolbar"><button class="btn ghost small" type="button" data-pw="${esc(u.username)}">Set password</button>
        ${u.username !== S.me.username ? `<button class="btn ${u.active ? "danger" : "ghost"} small" type="button" data-act="${esc(u.username)}" data-on="${u.active ? 0 : 1}">${u.active ? "Switch off" : "Switch on"}</button>` : ""}</td></tr>`).join("")}
      </tbody></table></section>
    <section class="card"><h2>Add a person</h2>
      <form class="form" id="team-form" style="margin-top:10px">
        <label>Name<input type="text" id="t-name" maxlength="40" required></label>
        <label>Username<input type="text" id="t-user" maxlength="30" pattern="[A-Za-z0-9._]+" required></label>
        <label>Role<select id="t-role">${Object.entries(t.roles).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("")}</select></label>
        <label>Password (8+)<input type="password" id="t-pw" minlength="8" autocomplete="new-password" required></label>
        <div class="toolbar wide"><button class="btn accent">Add</button><span class="msg-line" id="t-msg"></span></div>
      </form></section>
    <section class="card"><h2>Demo tools</h2><p class="muted">Reload the 9-week demo history and today's orders. Logins are kept.</p>
      <div class="toolbar" style="margin-top:10px"><button class="btn danger" id="reset-demo" type="button">Reset demo data</button>
      <label class="btn ghost">Import POS sales CSV<input type="file" id="pos-file" accept=".csv,text/csv" hidden></label></div>
      <div class="msg-line" id="demo-msg"></div></section>`;
  el.querySelectorAll("[data-pw]").forEach((b) => b.addEventListener("click", async () => {
    const pw = prompt(`New password for ${b.dataset.pw} (8+ characters):`);
    if (!pw) return;
    try { await post(`/api/team/${encodeURIComponent(b.dataset.pw)}/password`, { password: pw }); toast("Password changed. They'll need to log in again."); if (b.dataset.pw === S.me.username) location.href = "/login"; } catch (e) { toast(e.message); }
  }));
  el.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", async () => {
    try { await post(`/api/team/${encodeURIComponent(b.dataset.act)}/active`, { active: b.dataset.on === "1" }); drawTeam(el); } catch (e) { toast(e.message); }
  }));
  $("team-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await post("/api/team", { name: $("t-name").value, username: $("t-user").value, role: $("t-role").value, password: $("t-pw").value });
      toast("Added.");
      drawTeam(el);
    } catch (err) { flash($("t-msg"), err.message, false); }
  });
  $("reset-demo").addEventListener("click", async () => {
    if (!confirm("Reload all demo data? Notes added today will be removed. Logins are kept.")) return;
    flash($("demo-msg"), "Reloading…");
    try { const r = await post("/api/reset-demo"); flash($("demo-msg"), `Done: ${r.sales} sales rows, ${r.memories} memories.`); await loadState(); } catch (err) { flash($("demo-msg"), err.message, false); }
  });
  $("pos-file").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const fd = new FormData();
    fd.append("file", f);
    try { const r = await api("/api/pos-upload", { method: "POST", body: fd }); flash($("demo-msg"), `Imported ${r.rows} sales rows.`); } catch (err) { flash($("demo-msg"), err.message, false); }
  });
}

// -- top bar ------------------------------------------------------------------------------------------
async function loadState() {
  const s = await api(`/api/state?${wk()}`);
  S.st = s;
  S.maxWeek = s.max_week;
  if (S.week > S.maxWeek) S.week = S.maxWeek;
  $("restaurant").textContent = `${s.restaurant.name} · ${s.restaurant.city}`;
  $("today-pill").textContent = `${s.today_label} · ${s.clock}`;
  $("today-pill").title = "The demo restaurant's day and time";
  if (s.memory) {
    const hindsight = s.memory.mode === "hindsight";
    const mem = $("memory-pill");
    mem.hidden = false;
    mem.textContent = hindsight ? (s.memory.ok ? "Memory: Hindsight ✓" : "Memory: Hindsight (error)") : "Memory: offline file";
    mem.className = "pill " + (hindsight && s.memory.ok ? "ok" : "warn");
    mem.title = s.memory.detail || "";
    const llm = $("llm-pill");
    llm.hidden = false;
    llm.textContent = s.llm.mode === "groq" ? `AI: ${s.llm.label || "Groq"} on Groq ✓` : "AI: offline rules";
    llm.className = "pill " + (s.llm.mode === "groq" ? "ok" : "warn");
    llm.title = s.llm.model || s.llm.detail || "";
  }
}

// -- chat (floating widget) ------------------------------------------------------------------------------
const QUICK = {
  owner: [["Order for Friday?", "What should I order for Friday?"], ["How was last week?", "How was last week?"], ["Why run out?", "Why do we keep running out of chicken?"], ["Log: chicken ran out", "Chicken khatam 8:30 pe, 12 biryani orders mana kiye"]],
  chef: [["Aaj kitne plates?", "Aaj kitne plates expect karein?"], ["What's running low?", "What stock is running low?"], ["Why run out on Fridays?", "Why does chicken run out on Fridays?"], ["Log: paneer thrown", "2 kg paneer kharab ho gaya, phenk diya"]],
  worker: [["Kal kya kharidna hai?", "Kal kya kharidna hai?"], ["What's running low?", "What stock is running low?"], ["Is Sai Krishna reliable?", "Is Sai Krishna reliable?"], ["Log: paneer short", "Sai Krishna paneer bill pe 1.5 kg, aaya 1.3 kg"]],
};
let chatOpen = false;
let unread = 0;
let closeTimer = null;

function updateBadge() {
  const b = $("chat-badge");
  b.hidden = chatOpen || unread === 0;
  b.textContent = unread > 9 ? "9+" : String(unread);
}
function setChatOpen(open) {
  chatOpen = open;
  const panel = $("chat-panel");
  $("chat-bubble").setAttribute("aria-expanded", String(open));
  clearTimeout(closeTimer);
  if (open) {
    panel.classList.remove("closing");
    panel.hidden = false;
    unread = 0;
    updateBadge();
    $("chat").scrollTop = $("chat").scrollHeight;
    $("msg").focus();
  } else {
    if (panel.hidden) return;
    panel.classList.add("closing");
    closeTimer = setTimeout(() => { panel.hidden = true; panel.classList.remove("closing"); }, 200);
  }
}
function addMsg(who, text, extra = "") {
  const div = document.createElement("div");
  div.className = `msg ${who}`;
  div.innerHTML = fmt(text) + extra;
  $("chat").appendChild(div);
  $("chat").scrollTop = $("chat").scrollHeight;
  if (who === "bot" && !chatOpen) { unread++; updateBadge(); }
  return div;
}
async function send(text) {
  if (!text.trim()) return;
  addMsg("me", text);
  S.history.push({ role: "user", content: text });
  const typing = addMsg("bot typing", "Thinking…");
  try {
    const r = await post("/api/chat", { message: text, week: S.week, history: S.history.slice(-8) });
    typing.remove();
    const saved = (r.saved || []).map((e) => `<span class="saved">✓ Saved to memory: ${esc(e.summary)}</span>`).join("");
    const byLabel = r.by === "groq" ? `${S.st.llm?.label || "AI"} + memory tools` : r.by === "hindsight" ? "Hindsight reflect" : "built-in rules";
    const by = `<span class="by">${esc(byLabel)}${r.tools?.length ? " · " + esc(r.tools.join(", ")) : ""}${r.note ? " · " + esc(r.note) : ""}</span>`;
    addMsg("bot", r.reply, saved + by);
    S.history.push({ role: "assistant", content: r.reply });
    if (r.saved?.length) { await loadState(); }
  } catch (e) {
    typing.remove();
    addMsg("bot", "Something went wrong: " + e.message);
  }
}
function setupChat() {
  $("chat-bubble").addEventListener("click", () => setChatOpen(!chatOpen));
  $("chat-close").addEventListener("click", () => setChatOpen(false));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && chatOpen && !document.querySelector("dialog[open]")) setChatOpen(false); });
  $("quick").innerHTML = (QUICK[S.me.role] || []).map(([l, q]) => `<button type="button" data-q="${esc(q)}">${esc(l)}</button>`).join("");
  $("quick").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => send(b.dataset.q)));
  $("composer").addEventListener("submit", (ev) => { ev.preventDefault(); const v = $("msg").value; $("msg").value = ""; send(v); });
  $("msg").placeholder = { owner: "Type or speak… e.g. “Royal se Friday ko mat lo”", chef: "Type or speak… e.g. “Paneer khatam 9 baje”", worker: "Type or speak… e.g. “Royal late aaya 9:40 pe”" }[S.me.role];
  const hello = {
    owner: `Namaste ${S.me.name}! Ask me what to order, how last week went, or tell me what happened in the kitchen. I'll remember it.`,
    chef: `Namaste ${S.me.name}! Ask me about today's prep or stock, or tell me when something runs out or gets thrown away.`,
    worker: `Namaste ${S.me.name}! Ask me what to buy tomorrow or what's low, or tell me when a delivery is late, short or bad.`,
  }[S.me.role];
  addMsg("bot", hello);
  unread = 0;
  updateBadge();
  setupMic();
}

// Voice input (Chrome/Edge): speak in English or Hindi, with live feedback.
function setupMic() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const mic = $("mic");
  const langBtn = $("mic-lang");
  const input = $("msg");
  const defaultPlaceholder = input.placeholder;
  let rec = null;
  let listening = false; // shared by the click handler and the recognizer's events
  let micLang = "en-IN";
  let placeholderTimer = null;

  function setMicLang(l) {
    micLang = l;
    langBtn.textContent = l === "hi-IN" ? "हि" : "EN";
    langBtn.title = l === "hi-IN" ? "Voice language: Hindi / Hinglish (click for English)" : "Voice language: English (click for Hindi / Hinglish)";
  }
  setMicLang(micLang);
  langBtn.addEventListener("click", () => setMicLang(micLang === "en-IN" ? "hi-IN" : "en-IN"));
  function flashPlaceholder(text, ms = 5000) {
    clearTimeout(placeholderTimer);
    input.placeholder = text;
    placeholderTimer = setTimeout(() => { input.placeholder = defaultPlaceholder; }, ms);
  }
  function stopUi() {
    mic.classList.remove("live");
    input.classList.remove("listening");
    mic.title = "Speak (click to start, click again to stop)";
  }
  if (!SR) {
    mic.disabled = true;
    mic.title = "Voice input is not supported in this browser. Try Chrome or Edge.";
    langBtn.disabled = true;
    return;
  }
  mic.addEventListener("click", () => {
    if (rec) { listening = false; rec.stop(); return; } // second click: stop early
    if (!window.isSecureContext) {
      flashPlaceholder("🔒 Voice needs HTTPS or localhost. Open http://localhost:8000 on this computer.", 7000);
      return;
    }
    rec = new SR();
    rec.lang = micLang;
    rec.interimResults = true;
    rec.continuous = true;
    rec.maxAlternatives = 1;
    let finalText = "";
    listening = true;
    let silenceTimer = null;
    const SILENCE_MS = 4000;
    const MAX_MS = 30000;
    const maxTimer = setTimeout(() => { listening = false; if (rec) rec.stop(); }, MAX_MS);
    const resetSilence = () => {
      clearTimeout(silenceTimer);
      silenceTimer = setTimeout(() => { listening = false; if (rec) rec.stop(); }, SILENCE_MS);
    };
    resetSilence();
    mic.classList.add("live");
    input.classList.add("listening");
    mic.title = "Listening… click to stop";
    input.placeholder = micLang === "hi-IN" ? "🎙️ सुन रहा हूँ… बोलिए" : "🎙️ Listening… speak now";
    rec.onresult = (e) => {
      resetSilence();
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) finalText += t; else interim += t;
      }
      input.value = finalText + interim;
    };
    rec.onerror = (e) => {
      const messages = {
        "not-allowed": "🚫 Mic blocked. Allow microphone access for this site in your browser settings.",
        "service-not-allowed": "🚫 Mic blocked by the browser (voice needs HTTPS or localhost).",
        "no-speech": "🤔 I didn't hear anything. Click the mic and speak a little louder.",
        "audio-capture": "🎙️ No microphone found. Check your input device.",
        "network": "🌐 Voice needs an internet connection (the browser sends audio to its speech service).",
      };
      if (["not-allowed", "service-not-allowed", "audio-capture"].includes(e.error)) listening = false;
      if (messages[e.error]) flashPlaceholder(messages[e.error], 6000);
    };
    rec.onend = () => {
      if (listening) {
        try { rec.start(); return; } catch (err) { /* fall through to finish */ }
      }
      clearTimeout(silenceTimer);
      clearTimeout(maxTimer);
      stopUi();
      rec = null;
      listening = false;
      input.placeholder = defaultPlaceholder;
      if (input.value.trim()) $("composer").requestSubmit();
    };
    rec.start();
  });
}

// -- account -------------------------------------------------------------------------------------------------
function setupAccount() {
  $("logout").addEventListener("click", async () => { await post("/api/logout").catch(() => {}); location.href = "/login"; });
  $("change-pw").addEventListener("click", () => { $("pw-msg").textContent = ""; $("pw-form").reset(); $("pw-dialog").showModal(); });
  $("pw-form").addEventListener("submit", async (e) => {
    if (e.submitter?.value === "cancel") return;
    e.preventDefault();
    if ($("pw-new").value !== $("pw-again").value) return flash($("pw-msg"), "The two passwords don't match.", false);
    try { await post("/api/me/password", { password: $("pw-new").value }); location.href = "/login"; } catch (err) { flash($("pw-msg"), err.message, false); }
  });
}

(async function init() {
  S.me = await api("/api/me");
  $("who-name").textContent = S.me.name;
  $("who-role").textContent = S.me.role_label;
  $("avatar").textContent = S.me.name.slice(0, 1).toUpperCase();
  await loadState();
  S.week = S.maxWeek;
  buildNav();
  setupAccount();
  setupChat();
  window.addEventListener("hashchange", route);
  await route();
})();
