# KitchenRecall

**Petpooja knows what you sold. KitchenRecall remembers what you couldn't sell, and why.**

KitchenRecall is an ordering assistant for small Indian restaurants (20–80 seats). It sits next to the
billing (POS) software. The kitchen team sends it short messages, typed or spoken, in English or
Hinglish:

> "Chicken khatam 8:40 pe, 14 biryani orders mana kiye" · "Royal ka chicken 9:50 pe aaya" · "2 kg paneer phenk diya"

It keeps those messages in [Hindsight](https://hindsight.vectorize.io) memory. Each morning it tells
the owner what to order, and each Monday it says how the week went, in rupees and plain words.

## Who sees what

Everyone logs in. The server checks the role on every request; the page only hides what a role can't use.

| Role | Sees | Never sees |
|---|---|---|
| **Owner / Admin** | Everything: today's sales, the order planner and memory replay, stock, deliveries, buy list, orders, bookings, sales & rush hours, supplier scorecard and dish ideas, memory, the team | |
| **Kitchen / Chef** | Today's prep plan (plates by dish, lunch and dinner), the order board, live stock with run-out times, bookings (covers, no phone numbers), rush hours and popular dishes in plates, a quick log for run-outs and waste | Money of any kind, prices, supplier choice, the owner's memory and brief |
| **Purchase & stores** | Today's deliveries with a *Receive* form (weigh, time, quality), tomorrow's buy list with supplier rates and WhatsApp messages, low stock only, a quick log for late, short or bad deliveries | Sales, revenue, money lost, plans, bookings, orders |

The chat follows the same rules: each role gets only its own tools, and the kitchen and stores
assistants decline money questions.

**Demo logins** are in [`kitchenrecall/catalog.py`](kitchenrecall/catalog.py) (`DEMO_ACCOUNTS`), and the
login page offers them as one-click buttons while their demo passwords still work. They are made up,
for trying the app only. Before real use, change each password (Team & logins, or *Change my password*)
and set `KITCHENRECALL_DEMO_LOGINS=0`. Passwords are stored as scrypt hashes; sessions are random tokens
in an HttpOnly cookie, stored hashed, and last 12 hours. Five wrong passwords lock a username for a minute.

## What it does

| | |
|---|---|
| **What to order** | One quantity per ingredient, plus the supplier. Each choice is shown next to *what you usually order* and *what a sales-only forecast says*, with a "because…" that points to the actual kitchen messages. |
| **Monday message** | Last week in 5–8 lines: money made, money lost (turned-away orders, waste, short deliveries), and the reason for each loss, the best night, and one thing to do. Available in English and Hinglish; Hindi and Kannada need the AI model. It can be read aloud. |
| **Chat** | Ask "Friday ke liye kitna chicken?" or "Why do we keep running out?", or just report what happened. Voice input works in Hindi and English. |
| **What I've learned** | Patterns found in memory, each with its evidence, plus a Hindsight *reflect* summary. |
| **Memory replay** | A slider moves from Day 1 (empty memory) to today. The order gets better as memory fills up. This is the demo. |
| **Stock and run-out alerts** | Live stock = last night's count + what was received − what today's orders used − what was thrown away. Using the hour-by-hour sales pattern for this weekday, it says when something will run out ("Paneer runs out around 9:30pm unless the dairy arrives"). Staples (rice, butter, cream) show days left. |
| **Automatic buy list** | Tomorrow's order from the planner, minus what will still be in stock tonight for things that keep, plus staples that are running low. Grouped by supplier with a ready WhatsApp message. One click marks it as ordered. |
| **Receiving** | Stores staff weigh each delivery and note the time and quality. Short, late or bad deliveries are saved to memory automatically, in their name, and change the next order and the supplier scorecard. |
| **Rush hours & popular dishes** | A weekday × hour heatmap of plates sold, the lunch and dinner peaks, dishes and ingredients this week against last, and how much of each ingredient goes at lunch vs dinner, by weekday and week by week. |
| **Supplier scorecard** | On-time %, short deliveries, quality complaints, price rises, and money paid for stock that never came, with advice such as "buy all chicken from Sri Lakshmi: Rs 920 more a week, but no late or bad deliveries". |
| **Dish ideas** | Regional dishes worth adding (Paneer 65, Donne Biryani, Ghee Roast…), ranked by food cost and by what they'd fix: Paneer 65 uses the paneer now thrown away on Fridays. |
| **Orders & bookings** | A simple order screen (counts as a sale and uses up stock straight away), a kitchen board (new → cooking → ready), and table bookings that feed the chef's prep plan. No AI needed. |

## How Hindsight memory is used

| Step | Hindsight call | What it is for |
|---|---|---|
| Kitchen message arrives | `retain` (batched) with tags `kitchenrecall`, `week-NN` and `kind-<type>`, plus metadata (supplier, kg, time, orders lost) | Stores *why* things happened, which billing software cannot see |
| Planning an order | `list_memories` filtered by tags | Gets every stock-out, late delivery, short weight, waste, rule and busy night up to the chosen date |
| "Why…?" questions | `recall` and `reflect` | Finds and reasons over past events by meaning, including Hinglish |
| Replay slider | the same calls with `tags_match="any_strict"` on week tags | The agent only "knows" what it had learned by that week |
| Every Sunday night | `retain` of a POS weekly summary (plates, top dish, busiest hour, chicken used) | Memory also learns from the transactions, not only from people |
| A delivery is received | `retain` of short-weight, late or quality events, written by the stores login | The next order, warning and supplier score use it |

**Code does the maths, memory gives the reasons, the AI only words them.** All quantities and rupee
figures are computed in Python from the sales data and the remembered events. When the AI (Qwen on Groq) rewrites the
Monday message in another language, a guard checks every number in the output against the facts.
If any number was changed or invented, it falls back to the template.

## Run it

Needs Python 3.11+. The AI model is **Qwen** (`qwen/qwen3.8-27b`) on Groq; set `GROQ_MODEL` in `.env` to use another
Groq model, such as `openai/gpt-oss-120b`. Groq retires models over time: the `qwen/qwen3-32b` named in the
hackathon brief is no longer offered, so check https://console.groq.com/docs/models if a model stops working.

```powershell
python -m venv venv
\venv\Scripts\Activate.ps1.
pip install -r requirements.txt
copy .env.example .env      # then add HINDSIGHT_API_KEY and GROQ_API_KEY
python -m kitchenrecall.seed   # loads 9 weeks of demo history into the database and Hindsight
uvicorn kitchenrecall.app:app --reload
```

Open http://127.0.0.1:8000 and log in (see *Demo logins* above).

- **The demo clock.** The demo day is Mon 18 May 2026 at 19:00, so there are lunch sales, a dairy delivery
  that hasn't come, and a dinner rush ahead. Set `KITCHENRECALL_CLOCK=13:30` for another time, or
  `KITCHENRECALL_CLOCK=live` to use the computer's clock. *Reset demo data* (Team & logins) reloads the day.

- **No keys?** It still runs: memory goes to a local file and the chat uses built-in rules. The badges at the top show which mode is active.
- **Windows "path too long" error during `pip install`?** Create the venv in a short path such as `C:\venvs\kr`.
- Tests: `pytest -q`. They use a fake Hindsight client and never call real services.

## Deploy on Vercel

`vercel.json` deploys the app as one FastAPI service (`kitchenrecall.app:app`) that answers every path.
In the Vercel project's **Settings → Environment Variables**, add:

| Variable | Why |
|---|---|
| `GROQ_API_KEY`, `HINDSIGHT_API_KEY` | The AI and the memory. Never put them in a file in the repo. |
| `KITCHENRECALL_SECRET` | Any long random text. Signs login cookies so every server copy accepts them. Without it, a key derived from the two API keys is used. |
| `KITCHENRECALL_DEMO_LOGINS=0` | Optional: hides the one-click demo logins (and their passwords) on a public link. |

Also in **Settings → Functions → Function Regions**, pick the region nearest your users (for India:
**Mumbai, `bom1`**). Vercel's default is Washington, D.C. (`iad1`), which adds a round trip to the US on
every click.

How it behaves on Vercel:
- Each server copy starts with an empty disk (`/tmp`). It loads the demo restaurant in about a second and
  answers straight away from its local copy of memory, while it connects to Hindsight in the background
  (a fresh copy used to take ~18 s). Memories already in Hindsight are kept: a new copy never wipes what
  the kitchen taught it; only an empty bank gets the demo memories.
- Logins work on every copy. Orders, bookings, deliveries received and Team-page changes are kept only
  by the copy that made them, until it shuts down; what the kitchen *learns* from them goes to Hindsight
  and stays. Fine for a demo; a shared database would be needed for real use.
- The owner's **Reset demo** button still wipes and refills the Hindsight bank.

## Demo script (3 minutes)

1. **Day 1.** Drag the slider to *Day 1*. Memory is empty, so it can only repeat the usual order: 8 kg chicken from Royal (the cheapest), with no reasons.
2. **Watch it learn.** Step through the weeks. After the first Friday run-out it orders more. After Royal is late on two Fridays it switches to Sri Lakshmi. From week 5 it follows the owner's rule.
3. **Today.** At *Today*, a sales-only forecast says 11 kg from Royal. KitchenRecall says **12.5 kg from Sri Lakshmi**. Click the chicken row to see why: it ran out on 3 of the last 4 Fridays (each with the cook's original message), there is the owner's rule, and Royal was late on 4 Fridays.
4. **Thursday is an IPL night.** Click *Thu*. It orders more, citing the match nights it remembers.
5. **Monday message.** Switch to Hindi or Hinglish and press *Read aloud*. Every number in the AI's wording is checked against the facts.
6. **Teach it live.** Say or type "Paneer bill pe 3 kg, aaya 2.6 kg". It is saved to Hindsight, and the paneer warning updates.
7. **Ask why.** "Why do we keep running out of chicken?" It answers with dates and orders lost.
8. **Three people, one memory.** Log in as the stores worker: the paneer from Sai Krishna hasn't come, and the
   stock screen says it runs out tonight without it. *Receive* it as 1.3 kg on a 1.5 kg bill. Log in as the
   owner: the short delivery is already in memory, in the supplier scorecard and in the next order's warning.
   Log in as the chef: no rupees anywhere, and the chat says "that's for the owner" when asked about money.

Groq's free tier has a per-minute token limit. If you hit it during a demo, the chat answers with its built-in rules (the reply says so) instead of waiting.

## Project layout

```
kitchenrecall/
  catalog.py    restaurant, dishes and recipes, suppliers, demo calendar
  generator.py  9 weeks of realistic demo sales, supplier bills and kitchen messages
  db.py         SQLite: sales (daily and hourly), bills, deliveries, stock counts, bookings, orders, users
  memory.py     Hindsight adapter (retain/list/recall/reflect, tag filters), local fallback
  insights.py   patterns found in the remembered events
  analytics.py  live stock and run-out times, rush hours, popular dishes, ingredient use, the chef's prep plan
  suggest.py    supplier scorecard and advice, regional dish ideas
  ops.py        receiving (saves problems to memory), the buy list, bookings, customer orders
  auth.py       logins, roles and permissions
  planner.py    the order: forecast + memory adjustments + supplier choice + reasons
  brief.py      the Monday message and the number guard
  notes.py      turns a kitchen message into a structured memory (rules + Qwen)
  agent.py      Qwen tool-calling chat on Groq, with retries and an offline fallback
  service.py    ties it together
  app.py        FastAPI web app; every /api route checks the login and the role
static/         the login page and the app (plain HTML/JS/CSS, no build step)
tests/
```

The demo restaurant, *Ravi's Biryani House*, and its suppliers are made up.
