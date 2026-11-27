from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from dotenv import load_dotenv
from pydantic import BaseModel
from typing import List, Optional
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date as date_cls, timedelta
from string import Template
import json
import os
import re
import threading
import time

import anthropic
import requests

from . import config
from .config import ConfigError

load_dotenv()

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(ConfigError)
def config_error_handler(_: Request, exc: ConfigError):
    return JSONResponse(status_code=500, content={"detail": f"Config error: {exc}"})


DUFFEL_TOKEN = os.getenv("DUFFEL_ACCESS_TOKEN")
DUFFEL_BASE = "https://api.duffel.com"
DUFFEL_HEADERS = {
    "Authorization": f"Bearer {DUFFEL_TOKEN}",
    "Duffel-Version": "v2",
    "Content-Type": "application/json",
    "Accept": "application/json",
}


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.get("/api/config")
def show_config():
    """The settings currently in effect, for checking YAML edits took."""
    llm = config.load("llm")
    return {
        "llm_tasks": {
            name: {k: v for k, v in config.llm_task(name).items() if k not in ("system", "prompt")}
            for name in (llm.get("tasks") or {})
        },
        "search": config.search(),
    }


# --- Flight search (Duffel) + filtering/ranking from search.yaml ---

def _duration_hours(iso: str) -> float:
    m = re.fullmatch(r"P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?", iso or "")
    if not m:
        return 0.0
    d, h, mins = (int(x) if x else 0 for x in m.groups())
    return d * 24 + h + mins / 60


def _hour(iso: str) -> int:
    return int(iso[11:13])  # Duffel times are local to the airport: YYYY-MM-DDTHH:MM:SS


def duffel_offers(origin: str, destination: str, date: str, adults: int, scfg: dict) -> list:
    """All offers for a one-way leg, normalised, cheapest first."""
    duffel = scfg["duffel"]
    data = {
        "slices": [{"origin": origin, "destination": destination, "departure_date": date}],
        "passengers": [{"type": "adult"} for _ in range(adults)],
        "cabin_class": duffel.get("cabin_class", "economy"),
    }
    if duffel.get("max_connections") is not None:
        data["max_connections"] = duffel["max_connections"]
    r = requests.post(f"{DUFFEL_BASE}/air/offer_requests", json={"data": data},
                      headers=DUFFEL_HEADERS, params={"return_offers": "false"}, timeout=60)
    r.raise_for_status()
    offer_request_id = r.json()["data"]["id"]

    r2 = requests.get(
        f"{DUFFEL_BASE}/air/offers",
        params={"offer_request_id": offer_request_id, "sort": "total_amount",
                "limit": int(duffel.get("offers_considered", 50))},
        headers=DUFFEL_HEADERS, timeout=60,
    )
    r2.raise_for_status()
    out = []
    for o in r2.json()["data"]:
        s = o["slices"][0]
        out.append({
            "id": o["id"],
            "price": float(o["total_amount"]),
            "currency": o["total_currency"],
            "airline": o["owner"]["name"],
            "duration": s["duration"],
            "stops": len(s["segments"]) - 1,
            "departure": s["segments"][0]["departing_at"],
            "arrival": s["segments"][-1]["arriving_at"],
        })
    return out


def passes_filters(offer: dict, filters: dict) -> bool:
    if filters.get("max_stops") is not None and offer["stops"] > filters["max_stops"]:
        return False
    if filters.get("max_duration_hours") is not None and _duration_hours(offer["duration"]) > filters["max_duration_hours"]:
        return False
    if filters.get("earliest_departure_hour") is not None and _hour(offer["departure"]) < filters["earliest_departure_hour"]:
        return False
    if filters.get("latest_arrival_hour") is not None and _hour(offer["arrival"]) > filters["latest_arrival_hour"]:
        return False
    return True


def score(offer: dict, ranking: dict) -> float:
    s = offer["price"]
    s += ranking.get("per_stop", 0) * offer["stops"]
    s += ranking.get("per_flight_hour", 0) * _duration_hours(offer["duration"])
    start, end = (ranking.get("red_eye_hours") or [0, 5])[:2]
    if ranking.get("red_eye") and start <= _hour(offer["departure"]) < end:
        s += ranking["red_eye"]
    return round(s, 2)


def ranked_offers(origin, destination, date, adults, scfg) -> list:
    """Offers that pass the filters, best score first, each tagged with its score."""
    offers = [o for o in duffel_offers(origin, destination, date, adults, scfg)
              if passes_filters(o, scfg["filters"])]
    for o in offers:
        o["score"] = score(o, scfg["ranking"])
    return sorted(offers, key=lambda o: o["score"])


@app.get("/api/flights/search")
def search_flights(origin: str, destination: str, date: str, adults: int = 1):
    try:
        return ranked_offers(origin, destination, date, adults, config.search())[:10]
    except requests.HTTPError as e:
        raise HTTPException(status_code=400, detail=e.response.text)
    except ConfigError:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# --- Claude calls, driven by llm.yaml ---

def call_claude(task_cfg: dict, messages: list, system: Optional[str] = None, tools: Optional[list] = None):
    """One Messages API call using a task's settings from llm.yaml."""
    client = anthropic.Anthropic(api_key=os.getenv("ANTHROPIC_API_KEY"))
    extra = {}
    if task_cfg.get("effort"):
        extra["output_config"] = {"effort": task_cfg["effort"]}
    kwargs = {
        "model": task_cfg["model"],
        "max_tokens": int(task_cfg.get("max_tokens", 8000)),
        "messages": messages,
    }
    if system:
        kwargs["system"] = system
    if tools:
        kwargs["tools"] = tools
    try:
        if task_cfg.get("fallbacks"):
            extra["fallbacks"] = task_cfg["fallbacks"]
            response = client.beta.messages.create(
                betas=["server-side-fallback-2026-07-01"], extra_body=extra, **kwargs)
        else:
            response = client.messages.create(extra_body=extra, **kwargs)
    except anthropic.APIStatusError as e:
        raise HTTPException(502, f"Claude API error ({task_cfg['model']}): {e.message}")
    except anthropic.APIConnectionError:
        raise HTTPException(502, "Couldn't reach the Claude API.")
    if response.stop_reason == "refusal":
        raise HTTPException(502, "Claude declined to answer this request.")
    return response


def render(template: str, **values) -> str:
    try:
        return Template(template).substitute(**values)
    except KeyError as e:
        raise ConfigError(f"prompt uses unknown placeholder ${e.args[0]}; available: {sorted(values)}")
    except ValueError as e:
        raise ConfigError(f"bad placeholder in prompt ({e}); write $$ for a literal $")


def text_of(response) -> str:
    return "".join(b.text for b in response.content if b.type == "text").strip()


# --- Multi-leg agent: Claude decides which searches to run ---

TOOLS = [
    {
        "name": "search_flights",
        "description": "Search for one-way flights between two airports on a given date. "
                       "Returns the best options (filtered and ranked by the app's search settings).",
        "input_schema": {
            "type": "object",
            "properties": {
                "origin": {"type": "string", "description": "IATA airport code, e.g. JFK"},
                "destination": {"type": "string", "description": "IATA airport code, e.g. CDG"},
                "date": {"type": "string", "description": "Departure date in YYYY-MM-DD format"},
                "adults": {"type": "integer", "description": "Number of adult passengers"},
            },
            "required": ["origin", "destination", "date"],
            "additionalProperties": False,
        },
        "strict": True,
    }
]


class TripRequest(BaseModel):
    legs: List[dict]  # [{"origin": "JFK", "destination": "CDG", "date": "2026-06-01"}, ...]
    adults: int = 1


@app.post("/api/agent/cheapest-trip")
def find_cheapest_trip(trip: TripRequest):
    cfg = config.llm_task("multi_leg_agent")
    scfg = config.search()
    legs_desc = "\n".join(
        f"- Leg {i+1}: {l['origin']} → {l['destination']} on {l['date']}" for i, l in enumerate(trip.legs)
    )
    messages = [{"role": "user", "content": render(cfg["prompt"], adults=trip.adults, legs=legs_desc)}]

    for _ in range(int(cfg.get("max_turns", 8))):
        response = call_claude(cfg, messages, system=cfg.get("system"), tools=TOOLS)
        messages.append({"role": "assistant", "content": response.content})
        if response.stop_reason != "tool_use":
            return {"summary": text_of(response) or "No response generated.", "model": response.model}

        tool_results = []
        for block in response.content:
            if block.type != "tool_use":
                continue
            inp = block.input
            try:
                result = ranked_offers(inp["origin"], inp["destination"], inp["date"],
                                       inp.get("adults", trip.adults), scfg)[:5]
                tool_results.append({"type": "tool_result", "tool_use_id": block.id, "content": json.dumps(result)})
            except Exception as e:
                tool_results.append({"type": "tool_result", "tool_use_id": block.id,
                                     "content": f"Error searching flights: {e}", "is_error": True})
        messages.append({"role": "user", "content": tool_results})

    raise HTTPException(500, f"Agent stopped after max_turns={cfg.get('max_turns', 8)} without finishing.")


# --- Trip planner: home -> fly into A -> fly home from B, flexible dates ---

_leg_cache = {}  # (origin, destination, date, adults, settings) -> (timestamp, best_offer_or_None)
_cache_lock = threading.Lock()


def best_leg(origin: str, destination: str, date: str, adults: int, scfg: dict):
    """Best-scoring offer for a leg, cached. The cache key includes the search
    settings, so changing search.yaml never returns stale picks."""
    settings_key = json.dumps(scfg, sort_keys=True)
    key = (origin, destination, date, adults, settings_key)
    ttl = float(scfg["limits"].get("cache_minutes", 15)) * 60
    now = time.time()
    with _cache_lock:
        hit = _leg_cache.get(key)
        if hit and now - hit[0] < ttl:
            return hit[1]
    offers = ranked_offers(origin, destination, date, adults, scfg)
    best = {**offers[0], "origin": origin, "destination": destination, "date": date} if offers else None
    with _cache_lock:
        _leg_cache[key] = (now, best)
    return best


class PlanRequest(BaseModel):
    home: str
    destinations: List[str]            # cities they want to fly into
    return_from: List[str] = []        # cities they could fly home from; empty = same as destination
    depart_start: str                  # YYYY-MM-DD
    depart_end: str                    # YYYY-MM-DD (inclusive)
    min_nights: int
    max_nights: int
    adults: int = 1
    budget: Optional[float] = None


def _codes(items):
    return sorted({c.strip().upper() for c in items if c and c.strip()})


@app.post("/api/plan")
def plan_trip(req: PlanRequest):
    scfg = config.search()
    limits = scfg["limits"]
    max_searches = int(limits.get("max_searches", 60))

    home = req.home.strip().upper()
    dests = _codes(req.destinations)
    returns = _codes(req.return_from)
    if not home or not dests:
        raise HTTPException(400, "Enter a home airport and at least one destination.")
    try:
        d0 = date_cls.fromisoformat(req.depart_start)
        d1 = date_cls.fromisoformat(req.depart_end)
    except ValueError:
        raise HTTPException(400, "Dates must be YYYY-MM-DD.")
    if d1 < d0:
        raise HTTPException(400, "Latest departure must be on or after earliest departure.")
    if req.min_nights < 1 or req.max_nights < req.min_nights:
        raise HTTPException(400, "Trip length must be at least 1 night, and max ≥ min.")

    depart_dates = [d0 + timedelta(days=i) for i in range((d1 - d0).days + 1)]
    nights_range = list(range(req.min_nights, req.max_nights + 1))
    pairs = [(d, r) for d in dests for r in (returns or [d])]

    out_legs = {(home, d, dd.isoformat()) for d in dests for dd in depart_dates}
    ret_legs = {
        (r, home, (dd + timedelta(days=n)).isoformat())
        for _, r in pairs for dd in depart_dates for n in nights_range
    }
    all_legs = sorted(out_legs | ret_legs)
    if len(all_legs) > max_searches:
        raise HTTPException(
            400,
            f"That's {len(all_legs)} flight searches; the limit is {max_searches}. "
            "Narrow the date window, trip length range, or number of cities."
        )

    results, errors = {}, []
    with ThreadPoolExecutor(max_workers=int(limits.get("parallel_workers", 6))) as pool:
        futures = {pool.submit(best_leg, o, d, dt, req.adults, scfg): (o, d, dt) for o, d, dt in all_legs}
        for f in as_completed(futures):
            leg = futures[f]
            try:
                results[leg] = f.result()
            except Exception as e:
                results[leg] = None
                errors.append(f"{leg[0]}→{leg[1]} {leg[2]}: {e}")

    trips = []
    for dest, ret in pairs:
        for dd in depart_dates:
            out = results.get((home, dest, dd.isoformat()))
            if not out:
                continue
            for n in nights_range:
                back = results.get((ret, home, (dd + timedelta(days=n)).isoformat()))
                if not back or back["currency"] != out["currency"]:
                    continue
                total = round(out["price"] + back["price"], 2)
                trips.append({
                    "destination": dest,
                    "return_from": ret,
                    "depart_date": dd.isoformat(),
                    "return_date": back["date"],
                    "nights": n,
                    "total": total,
                    "score": round(out["score"] + back["score"], 2),
                    "currency": out["currency"],
                    "within_budget": req.budget is None or total <= req.budget,
                    "outbound": out,
                    "inbound": back,
                })
    trips.sort(key=lambda t: (t["score"], t["total"]))

    ranking = scfg["ranking"]
    uses_penalties = any(ranking.get(k) for k in ("per_stop", "per_flight_hour", "red_eye"))
    return {
        "searched": len(all_legs),
        "ranked_by": "score" if uses_penalties else "price",
        "trips": trips,
        "errors": errors[:5],
    }


class AdviceRequest(BaseModel):
    preferences: dict
    trips: List[dict]


@app.post("/api/plan/advice")
def plan_advice(req: AdviceRequest):
    """Ask Claude to recommend from the already-priced options (no extra flight searches)."""
    if not req.trips:
        raise HTTPException(400, "Run a search first.")
    cfg = config.llm_task("trip_advice")
    leg_keys = ("airline", "stops", "duration", "departure", "arrival")
    options = [
        {k: t[k] for k in ("destination", "return_from", "depart_date", "return_date",
                           "nights", "total", "currency", "within_budget")}
        | {"outbound": {k: t["outbound"][k] for k in leg_keys},
           "inbound": {k: t["inbound"][k] for k in leg_keys}}
        for t in req.trips[: int(cfg.get("max_options", 25))]
    ]
    prompt = render(
        cfg["prompt"],
        preferences=json.dumps(req.preferences, indent=2),
        options=json.dumps(options, indent=2),
        max_words=cfg.get("max_words", 200),
    )
    response = call_claude(cfg, [{"role": "user", "content": prompt}], system=cfg.get("system"))
    return {"advice": text_of(response) or "No recommendation generated.", "model": response.model}
