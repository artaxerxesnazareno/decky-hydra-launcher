"""
Persists what the plugin knows about playtime already synced to Hydra, so time
played while the plugin wasn't running (Decky disabled, Desktop Mode) can be
found and synced later. The frontend owns the format; this only stores it.
"""

import json
import os

EMPTY_LEDGER = {"games": {}, "outbox": []}


def load_ledger(path):
    try:
        with open(path) as f:
            return {**EMPTY_LEDGER, **json.load(f)}
    except (OSError, ValueError):
        return dict(EMPTY_LEDGER)


def save_ledger(path, ledger):
    # Written to a temp file first so a crash never leaves a truncated ledger,
    # which would make every game look unsynced again
    tmp_path = f"{path}.tmp"
    with open(tmp_path, "w") as f:
        json.dump(ledger, f)
    os.replace(tmp_path, path)
