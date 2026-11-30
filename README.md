# Elsewhere: open-jaw trip planner

Land in one city, fly home from another, and pay as little as possible.

You give Elsewhere your home airport, the city you want to land in, the city you'd fly home from, a window of departure dates and how long you want to stay. It checks every date and route combination, including the flight between the two cities, and ranks the complete trips by price. An optional AI recommendation (Claude) then weighs price against stops, flight times and airline choice.

## Features

- **Open-jaw trips.** Fly into one city and home from another, e.g. New York → Paris, Barcelona → New York.
- **Middle flight.** Finds the flight between the two cities after the number of nights you choose in the first one.
- **Two airline modes:**
  - *Cheapest mix:* any airline, lowest price per flight.
  - *Same airline or partners:* all flights on one airline or within one alliance (Star Alliance, oneworld, SkyTeam).

  Every trip shows the price difference between the two modes.
- **Flexible dates.** A price calendar of departure day × trip length shows when it's cheapest to go.
- **Budget filter** and a by-route comparison.
- **AI recommendation.** Claude reviews the priced options and suggests the best one.
- **Multi-city AI agent.** Enter any list of flights and Claude searches each one and writes up the cheapest itinerary.
- **Configurable** through YAML files: which Claude model to use, prompts, search filters and ranking.

## How it works

```
frontend/  React + Vite single-page app (port 5173)
backend/   FastAPI server (port 8000)
  app/main.py        API endpoints, flight search, trip ranking, Claude calls
  app/config.py      loads the YAML config files
  config/*.yaml      settings you can edit without touching code
  check_keys.py      checks that your API keys work
```

- **Flight data:** [Duffel](https://duffel.com) API.
- **AI:** the [Anthropic API](https://docs.anthropic.com) (Claude).
- **Planner searches** (`POST /api/plan`) run in parallel as plain code, with no AI involved: fast, free and predictable. Results are cached for 15 minutes.
- **Claude is called only** when you click "Ask for a recommendation" or use the Multi-city tab.

## Setup

You need Python 3.9+, Node.js 18+, a [Duffel](https://app.duffel.com) access token and an [Anthropic API key](https://console.anthropic.com) with credits.

### 1. Backend

```bash
cd backend
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
cp .env.example .env        # then add your keys to .env
.venv/bin/python check_keys.py --live   # confirms both keys work
.venv/bin/uvicorn app.main:app --port 8000 --reload
```

### 2. Frontend

In a second terminal:

```bash
cd frontend
npm install
npm run dev
```

Open http://localhost:5173. The frontend forwards `/api` requests to the backend.

### API keys

Keys live in `backend/.env`, which is git-ignored and never committed:

```
ANTHROPIC_API_KEY=sk-ant-...
DUFFEL_ACCESS_TOKEN=duffel_test_...
```

A `duffel_test_` token returns sandbox data, with fake fares and a test airline called "Duffel Airways". Use a `duffel_live_` token for real fares.

To check your keys at any time, run this from `backend/`:

```bash
.venv/bin/python check_keys.py          # free checks
.venv/bin/python check_keys.py --live   # also sends one tiny message per configured model
```

## Configuration

Everything below is read on each request, so edits apply without restarting the server.

### `backend/config/llm.yaml`: how Claude is used

Defaults, plus overrides for each feature (`trip_advice`, `multi_leg_agent`):

| Key | What it does |
|---|---|
| `model` | Claude model ID, e.g. `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5` |
| `effort` | `low` … `max`: how much the model reasons before answering |
| `max_tokens` | maximum response length |
| `fallbacks` | `default` to retry on a fallback model if a request is declined; `null` to turn off (use `null` for Haiku) |
| `system`, `prompt` | the instructions; `$placeholders` are filled in by the backend |

### `backend/config/search.yaml`: how flights are searched and ranked

- **`duffel`:** cabin class, maximum connections, and how many offers to consider per search.
- **`limits`:** maximum searches per request, parallel workers, cache time.
- **`filters`:** maximum stops, maximum flight hours, earliest departure hour, latest arrival hour.
- **`ranking`:** penalties added to the price for stops, flight hours and red-eyes. With all penalties at 0, the ranking is pure cheapest-first.

### `backend/config/alliances.yaml`

Which airlines belong to each alliance, by 2-letter IATA code. It's used by the *Same airline or partners* mode. Membership changes over time, so update it as needed.

To see the settings currently in effect, open `GET http://localhost:8000/api/config`.

## API

| Endpoint | Purpose |
|---|---|
| `POST /api/plan` | Search and rank open-jaw trips (including the middle flight) |
| `POST /api/plan/advice` | Claude's recommendation for a set of priced trips |
| `POST /api/agent/cheapest-trip` | Multi-city agent: Claude searches each flight with a tool |
| `GET /api/flights/search` | Single one-way search |
| `GET /api/config` | Current settings |
| `GET /api/health` | Health check |

## Limitations

- **Totals are separate one-way fares added together,** not a single ticket. A missed connection between separately booked flights isn't protected.
- **The flight between cities could be a train.** Trains aren't searched.
- **Search size is capped** at 60 flight searches per request (set in `search.yaml`) to keep response times around 30 seconds or less.
- **The alliance list is maintained by hand.**
