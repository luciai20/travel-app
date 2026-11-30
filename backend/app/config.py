"""Loads the YAML files in backend/config/, re-reading them whenever they change."""
import os
import threading
from pathlib import Path

import yaml

CONFIG_DIR = Path(os.getenv("CONFIG_DIR", Path(__file__).resolve().parent.parent / "config"))

_cache = {}  # name -> (mtime, data)
_lock = threading.Lock()


class ConfigError(Exception):
    pass


def load(name: str) -> dict:
    path = CONFIG_DIR / f"{name}.yaml"
    try:
        mtime = path.stat().st_mtime
    except FileNotFoundError:
        raise ConfigError(f"Missing config file: {path}")
    with _lock:
        hit = _cache.get(name)
        if hit and hit[0] == mtime:
            return hit[1]
    try:
        data = yaml.safe_load(path.read_text()) or {}
    except yaml.YAMLError as e:
        raise ConfigError(f"{path.name} is not valid YAML: {e}")
    if not isinstance(data, dict):
        raise ConfigError(f"{path.name} must be a mapping at the top level")
    with _lock:
        _cache[name] = (mtime, data)
    return data


VALID_EFFORT = {"low", "medium", "high", "xhigh", "max"}


def llm_task(task: str) -> dict:
    """Settings for one LLM task: `defaults` merged with `tasks.<task>`."""
    cfg = load("llm")
    tasks = cfg.get("tasks") or {}
    if task not in tasks:
        raise ConfigError(f"llm.yaml has no task named '{task}'")
    merged = {**(cfg.get("defaults") or {}), **(tasks[task] or {})}
    if not merged.get("model"):
        raise ConfigError(f"llm.yaml: no model set for '{task}'")
    if merged.get("effort") and merged["effort"] not in VALID_EFFORT:
        raise ConfigError(f"llm.yaml: effort for '{task}' must be one of {sorted(VALID_EFFORT)}")
    return merged


def alliances() -> dict:
    """Airline IATA code -> alliance name."""
    out = {}
    for name, codes in (load("alliances") or {}).items():
        for code in codes or []:
            out[str(code).upper()] = name
    return out


def search() -> dict:
    cfg = load("search")
    return {
        "duffel": cfg.get("duffel") or {},
        "limits": cfg.get("limits") or {},
        "filters": cfg.get("filters") or {},
        "ranking": cfg.get("ranking") or {},
    }
