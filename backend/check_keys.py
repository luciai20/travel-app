"""Check that the API keys in backend/.env work.

Run from the backend folder:
    .venv/bin/python check_keys.py           # free checks only
    .venv/bin/python check_keys.py --live    # also send one tiny real message per model (fractions of a cent)
"""
import sys
from pathlib import Path

import anthropic
import requests
import yaml
from dotenv import dotenv_values

HERE = Path(__file__).resolve().parent
env = dotenv_values(HERE / ".env")
live = "--live" in sys.argv
ok = True


def report(passed, label, detail=""):
    global ok
    ok = ok and passed
    print(f"  {'✅' if passed else '❌'} {label}" + (f": {detail}" if detail else ""))


def mask(key):
    return f"{key[:12]}…{key[-4:]}" if key and len(key) > 20 else "(missing)"


# --- Duffel ---
print("\nDuffel (flight data)")
duffel = env.get("DUFFEL_ACCESS_TOKEN") or ""
print(f"  key: {mask(duffel)}")
if not duffel:
    report(False, "DUFFEL_ACCESS_TOKEN is not set in .env")
else:
    mode = "TEST: fake fares, can't book" if duffel.startswith("duffel_test_") else \
           "LIVE: real fares" if duffel.startswith("duffel_live_") else "unknown key type"
    try:
        r = requests.get(
            "https://api.duffel.com/air/airlines", params={"limit": 1}, timeout=20,
            headers={"Authorization": f"Bearer {duffel}", "Duffel-Version": "v2", "Accept": "application/json"},
        )
        if r.status_code == 200:
            report(True, "key accepted", mode)
        elif r.status_code == 401:
            report(False, "key rejected (401)", "check for typos or a revoked token")
        else:
            report(False, f"unexpected HTTP {r.status_code}", r.text[:150])
    except requests.RequestException as e:
        report(False, "couldn't reach Duffel", str(e))


# --- Anthropic ---
print("\nAnthropic (Claude)")
akey = env.get("ANTHROPIC_API_KEY") or ""
print(f"  key: {mask(akey)}")
if not akey:
    report(False, "ANTHROPIC_API_KEY is not set in .env")
else:
    client = anthropic.Anthropic(api_key=akey, max_retries=0)
    available = set()
    try:
        available = {m.id for m in client.models.list(limit=100)}
        report(True, "key accepted", f"{len(available)} models available")
    except anthropic.AuthenticationError:
        report(False, "key rejected (401)", "check for typos or a revoked key")
    except anthropic.APIError as e:
        report(False, "API error", str(e)[:150])

    if available:
        cfg = yaml.safe_load((HERE / "config" / "llm.yaml").read_text())
        defaults = cfg.get("defaults") or {}
        models = {}
        for name, task in (cfg.get("tasks") or {}).items():
            models.setdefault({**defaults, **(task or {})}["model"], []).append(name)

        for model, tasks in models.items():
            label = f"{model} (used by {', '.join(tasks)})"
            if model not in available:
                report(False, label, "not available to this key; check the spelling in llm.yaml")
                continue
            if not live:
                report(True, label, "available (run with --live to test billing)")
                continue
            try:
                resp = client.messages.create(
                    model=model, max_tokens=300,
                    messages=[{"role": "user", "content": "Reply with just: OK"}],
                    extra_body={"output_config": {"effort": "low"}},
                )
                text = "".join(b.text for b in resp.content if b.type == "text").strip()
                report(True, label, f'replied "{text[:20]}" ({resp.usage.input_tokens}+{resp.usage.output_tokens} tokens)')
            except anthropic.BadRequestError as e:
                msg = str(e)
                if "credit balance" in msg:
                    report(False, label, "no credits: add some at console.anthropic.com → Settings → Billing")
                else:
                    report(False, label, msg[:200])
            except anthropic.PermissionDeniedError as e:
                report(False, label, f"no permission for this model: {str(e)[:150]}")
            except anthropic.RateLimitError:
                report(False, label, "rate limited; wait a minute and retry")
            except anthropic.APIError as e:
                report(False, label, str(e)[:200])

print("\n" + ("All checks passed." if ok else "Some checks failed; see above.") + "\n")
sys.exit(0 if ok else 1)
