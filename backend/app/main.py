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
            "airline_code": o["owner"].get("iata_code"),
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

_leg_cache = {}  # (origin, destination, date, adults, settings) -> (timestamp, offers)
_cache_lock = threading.Lock()
OFFERS_KEPT_PER_LEG = 30


def leg_offers(origin: str, destination: str, date: str, adults: int, scfg: dict) -> list:
    """Filtered offers for a leg, best score first, cached. The cache key includes
    the search settings, so changing search.yaml never returns stale picks."""
    settings_key = json.dumps(scfg, sort_keys=True)
    key = (origin, destination, date, adults, settings_key)
    ttl = float(scfg["limits"].get("cache_minutes", 15)) * 60
    now = time.time()
    with _cache_lock:
        hit = _leg_cache.get(key)
        if hit and now - hit[0] < ttl:
            return hit[1]
    offers = [
        {**o, "origin": origin, "destination": destination, "date": date}
        for o in ranked_offers(origin, destination, date, adults, scfg)[:OFFERS_KEPT_PER_LEG]
    ]
    with _cache_lock:
        _leg_cache[key] = (now, offers)
    return offers


def airline_group(offer: dict, alliance_of: dict):
    """(group key, label) used to match 'same airline or partners'."""
    code = (offer.get("airline_code") or "").upper()
    if code in alliance_of:
        return alliance_of[code], alliance_of[code]
    return f"airline:{code or offer['airline']}", offer["airline"]


def best_per_group(offers: list, alliance_of: dict) -> dict:
    """group key -> (best offer in that group, label). Offers are already best-first."""
    out = {}
    for o in offers:
        key, label = airline_group(o, alliance_of)
        out.setdefault(key, (o, label))
    return out


def combine(flights: list, group_label=None):
    if any(f["currency"] != flights[0]["currency"] for f in flights):
        return None
    return {
        "flights": flights,
        "total": round(sum(f["price"] for f in flights), 2),
        "score": round(sum(f["score"] for f in flights), 2),
        "currency": flights[0]["currency"],
        "group": group_label,
    }


def cheapest_option(legs: list, alliance_of: dict):
    flights = [offers[0] for offers in legs]
    groups = {airline_group(f, alliance_of) for f in flights}
    label = next(iter(groups))[1] if len(groups) == 1 else None  # cheapest mix happens to match
    return combine(flights, group_label=label)


def partner_option(legs: list, alliance_of: dict):
    """Cheapest combination where every flight is the same airline or alliance."""
    per_leg = [best_per_group(offers, alliance_of) for offers in legs]
    common = set(per_leg[0]).intersection(*per_leg[1:])
    best = None
    for g in common:
        opt = combine([leg[g][0] for leg in per_leg], group_label=per_leg[0][g][1])
        if opt and (best is None or (opt["score"], opt["total"]) < (best["score"], best["total"])):
            best = opt
    return best


def _option_view(opt):
    """Shape an option for the frontend: outbound / middle (or None) / inbound."""
    if not opt:
        return None
    f = opt["flights"]
    return {
        "total": opt["total"],
        "score": opt["score"],
        "currency": opt["currency"],
        "group": opt["group"],
        "outbound": f[0],
        "middle": f[1] if len(f) == 3 else None,
        "inbound": f[-1],
    }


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
    middle_nights: Optional[int] = None   # nights in the first city before the middle flight
    airline_pref: str = "cheapest"        # "cheapest" | "partners"


def _codes(items):
    return sorted({c.strip().upper() for c in items if c and c.strip()})


@app.post("/api/plan")
def plan_trip(req: PlanRequest):
    scfg = config.search()
    alliance_of = config.alliances()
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
    if req.airline_pref not in ("cheapest", "partners"):
        raise HTTPException(400, "airline_pref must be 'cheapest' or 'partners'.")

    depart_dates = [d0 + timedelta(days=i) for i in range((d1 - d0).days + 1)]
    nights_range = list(range(req.min_nights, req.max_nights + 1))
    pairs = [(d, r) for d in dests for r in (returns or [d])]
    has_middle = any(d != r for d, r in pairs)

    middle_nights = req.middle_nights if req.middle_nights is not None else max(1, req.min_nights // 2)
    if has_middle and not (1 <= middle_nights < req.max_nights):
        raise HTTPException(400, f"Nights in the first city must be between 1 and {req.max_nights - 1}.")

    out_legs = {(home, d, dd.isoformat()) for d in dests for dd in depart_dates}
    mid_legs = {
        (d, r, (dd + timedelta(days=middle_nights)).isoformat())
        for d, r in pairs if d != r for dd in depart_dates
    }
    ret_legs = {
        (r, home, (dd + timedelta(days=n)).isoformat())
        for d, r in pairs for dd in depart_dates for n in nights_range
        if d == r or n > middle_nights
    }
    all_legs = sorted(out_legs | mid_legs | ret_legs)
    if len(all_legs) > max_searches:
        raise HTTPException(
            400,
            f"That's {len(all_legs)} flight searches; the limit is {max_searches}. "
            "Narrow the date window, trip length range, or number of cities."
        )

    results, errors = {}, []
    with ThreadPoolExecutor(max_workers=int(limits.get("parallel_workers", 6))) as pool:
        futures = {pool.submit(leg_offers, o, d, dt, req.adults, scfg): (o, d, dt) for o, d, dt in all_legs}
        for f in as_completed(futures):
            leg = futures[f]
            try:
                results[leg] = f.result()
            except Exception as e:
                results[leg] = []
                errors.append(f"{leg[0]}→{leg[1]} {leg[2]}: {e}")

    trips, no_partner_match = [], 0
    for dest, ret in pairs:
        middle = dest != ret
        for dd in depart_dates:
            out = results.get((home, dest, dd.isoformat())) or []
            mid = results.get((dest, ret, (dd + timedelta(days=middle_nights)).isoformat())) or [] if middle else None
            for n in nights_range:
                if middle and n <= middle_nights:
                    continue
                back = results.get((ret, home, (dd + timedelta(days=n)).isoformat())) or []
                legs = [out, mid, back] if middle else [out, back]
                if any(not offers for offers in legs):
                    continue

                cheap = cheapest_option(legs, alliance_of)
                partner = partner_option(legs, alliance_of)
                chosen, other = (partner, cheap) if req.airline_pref == "partners" else (cheap, partner)
                if not chosen:
                    no_partner_match += req.airline_pref == "partners"
                    continue

                view = _option_view(chosen)
                trips.append({
                    "destination": dest,
                    "return_from": ret,
                    "depart_date": dd.isoformat(),
                    "middle_date": view["middle"]["date"] if view["middle"] else None,
                    "return_date": view["inbound"]["date"],
                    "nights": n,
                    "middle_nights": middle_nights if middle else None,
                    **view,
                    "within_budget": req.budget is None or view["total"] <= req.budget,
                    "alternative": _option_view(other),
                })
    trips.sort(key=lambda t: (t["score"], t["total"]))

    ranking = scfg["ranking"]
    uses_penalties = any(ranking.get(k) for k in ("per_stop", "per_flight_hour", "red_eye"))
    return {
        "searched": len(all_legs),
        "ranked_by": "score" if uses_penalties else "price",
        "airline_pref": req.airline_pref,
        "middle_nights": middle_nights if has_middle else None,
        "no_partner_match": no_partner_match,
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
    leg_keys = ("origin", "destination", "airline", "stops", "duration", "departure", "arrival", "price")

    def legs_of(o):
        legs = {"outbound": {k: o["outbound"][k] for k in leg_keys}}
        if o.get("middle"):
            legs["middle_flight"] = {k: o["middle"][k] for k in leg_keys}
        legs["homeward"] = {k: o["inbound"][k] for k in leg_keys}
        return legs

    options = []
    for t in req.trips[: int(cfg.get("max_options", 25))]:
        item = {k: t.get(k) for k in ("destination", "return_from", "depart_date", "middle_date", "return_date",
                                      "nights", "middle_nights", "total", "currency", "within_budget")}
        item["same_airline_or_alliance"] = t.get("group")
        item.update(legs_of(t))
        alt = t.get("alternative")
        if alt:
            item["other_option"] = {"total": alt["total"], "same_airline_or_alliance": alt.get("group")}
        options.append(item)
    prompt = render(
        cfg["prompt"],
        preferences=json.dumps(req.preferences, indent=2),
        options=json.dumps(options, indent=2),
        max_words=cfg.get("max_words", 200),
    )
    response = call_claude(cfg, [{"role": "user", "content": prompt}], system=cfg.get("system"))
    return {"advice": text_of(response) or "No recommendation generated.", "model": response.model}
