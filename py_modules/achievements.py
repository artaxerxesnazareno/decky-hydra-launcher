"""
Reads unlocked achievements from the files written by Steam emulators inside a
game's Wine prefix (and from Steam's own library cache), mirroring the parsers
used by Hydra Launcher so the plugin can sync achievements while Hydra is
closed, e.g. when the game is started from a Steam shortcut in Game Mode.
"""

import glob
import json
import os
import re
import struct

UNLOCKED_PATTERN = re.compile(r"\bunlocked\s*=\s*true\b", re.IGNORECASE)
UNLOCK_TIME_PATTERN = re.compile(r"(?:^|[{,\s])time\s*=\s*(\d+)", re.IGNORECASE)
MICROSECOND_TIMESTAMP_LENGTH = 7


def _read_text(file_path):
    with open(file_path, "r", encoding="utf-8-sig", errors="replace") as f:
        return f.read()


def _ini_parse(file_path):
    section = ""
    result = {}

    for line in re.split(r"[\r\n]+", _read_text(file_path)):
        line = line.strip()

        if not line or line.startswith("#") or line.startswith(";"):
            continue

        if line.startswith("[") and line.endswith("]"):
            section = line[1:-1]
            result[section] = {}
            continue

        name, _, value = line.partition("=")
        result.setdefault(section, {})[name.strip()] = value.strip()

    return result


def _json_parse(file_path):
    return json.loads(_read_text(file_path))


def _to_ms(seconds):
    try:
        return int(float(seconds) * 1000)
    except (TypeError, ValueError):
        return 0


def _parse_unlock_time(unlock_time):
    if isinstance(unlock_time, str) and len(unlock_time) == MICROSECOND_TIMESTAMP_LENGTH:
        return _to_ms(unlock_time) * 1000
    return _to_ms(unlock_time)


def _hex_uint32(value):
    raw = bytes.fromhex(str(value))[:4].ljust(4, b"\0")
    return struct.unpack("<I", raw)[0]


def _process_default(data, achieved_key="Achieved", unlock_time_key="UnlockTime"):
    return [
        {"name": name, "unlockTime": _to_ms(values.get(unlock_time_key))}
        for name, values in data.items()
        if isinstance(values, dict) and str(values.get(achieved_key)) == "1"
    ]


def _process_goldberg(data):
    items = data if isinstance(data, list) else [
        {"name": name, **values} for name, values in data.items() if isinstance(values, dict)
    ]

    return [
        {"name": item.get("name"), "unlockTime": _to_ms(item.get("earned_time"))}
        for item in items
        if isinstance(item, dict) and item.get("earned")
    ]


def _process_online_fix(data):
    achievements = []

    for name, values in data.items():
        if not isinstance(values, dict):
            continue
        if values.get("achieved") == "true":
            achievements.append({"name": name, "unlockTime": _to_ms(values.get("timestamp"))})
        elif values.get("Achieved") == "true":
            achievements.append({"name": name, "unlockTime": _parse_unlock_time(values.get("TimeUnlocked"))})

    return achievements


def _process_cream_api(data):
    return [
        {"name": name, "unlockTime": _parse_unlock_time(values.get("unlocktime"))}
        for name, values in data.items()
        if isinstance(values, dict) and values.get("achieved") == "true"
    ]


def _process_skidrow(data):
    achievements = []

    for name, value in data.get("Achievements", {}).items():
        parts = value.split("@")
        if parts[0] == "1":
            achievements.append({"name": name, "unlockTime": _to_ms(parts[-1])})

    return achievements


def _process_rld(data):
    achievements = []

    for name, values in data.items():
        if name == "Steam" or not isinstance(values, dict) or not values.get("State"):
            continue
        if _hex_uint32(values["State"]) == 1:
            achievements.append({"name": name, "unlockTime": _hex_uint32(values.get("Time", "0")) * 1000})

    return achievements


def _process_razor1911(file_path):
    achievements = []

    for line in _read_text(file_path).splitlines():
        parts = line.split(" ")
        if len(parts) >= 3 and parts[1] == "1":
            achievements.append({"name": parts[0], "unlockTime": _to_ms(parts[2])})

    return achievements


def _process_user_stats(data):
    achievements = []

    for name, value in data.get("ACHIEVEMENTS", {}).items():
        value = str(value)
        if not UNLOCKED_PATTERN.search(value):
            continue
        match = UNLOCK_TIME_PATTERN.search(value)
        if match:
            achievements.append({"name": name.replace('"', ""), "unlockTime": int(match.group(1)) * 1000})

    return achievements


def _process_steam_cache(data):
    for entry in data:
        if isinstance(entry, list) and entry and entry[0] == "achievements":
            highlights = entry[1].get("data", {}).get("vecHighlight", [])
            return [
                {"name": a.get("strID"), "unlockTime": _to_ms(a.get("rtUnlocked"))}
                for a in highlights
                if a.get("bAchieved")
            ]
    return []


def _default_ini(file_path):
    return _process_default(_ini_parse(file_path))


# (folder relative to the Wine user/public dir, file location, parser)
# Paths follow Hydra's find-achievement-files.ts.
_APPDATA = os.path.join("AppData", "Roaming")
_LOCAL_APPDATA = os.path.join("AppData", "Local")

USER_LOCATIONS = [
    (os.path.join(_APPDATA, "Steam", "CODEX"), ["{id}", "achievements.ini"], _default_ini),
    (os.path.join(_APPDATA, "Goldberg SteamEmu Saves"), ["{id}", "achievements.json"], lambda p: _process_goldberg(_json_parse(p))),
    (os.path.join(_APPDATA, "GSE Saves"), ["{id}", "achievements.json"], lambda p: _process_goldberg(_json_parse(p))),
    (os.path.join(_APPDATA, "EMPRESS", "remote"), ["{id}", "achievements.json"], lambda p: _process_goldberg(_json_parse(p))),
    (os.path.join(_APPDATA, "CreamAPI"), ["{id}", "stats", "CreamAPI.Achievements.cfg"], lambda p: _process_cream_api(_ini_parse(p))),
    (os.path.join(_APPDATA, "SmartSteamEmu"), ["{id}", "User", "Achievements.ini"], _default_ini),
    (os.path.join(_APPDATA, "RLE"), ["{id}", "achievements.ini"], _default_ini),
    (os.path.join(_APPDATA, ".1911"), ["{id}", "achievement"], _process_razor1911),
    (os.path.join("Documents", "SKIDROW"), ["{id}", "SteamEmu", "UserStats", "achiev.ini"], lambda p: _process_skidrow(_ini_parse(p))),
    (os.path.join("Documents", "Player"), ["{id}", "SteamEmu", "UserStats", "achiev.ini"], lambda p: _process_skidrow(_ini_parse(p))),
    (os.path.join(_LOCAL_APPDATA, "SKIDROW"), ["{id}", "SteamEmu", "UserStats", "achiev.ini"], lambda p: _process_skidrow(_ini_parse(p))),
]

PUBLIC_LOCATIONS = [
    (os.path.join("Documents", "Steam", "CODEX"), ["{id}", "achievements.ini"], _default_ini),
    (os.path.join("Documents", "Steam", "RUNE"), ["{id}", "achievements.ini"], _default_ini),
    (os.path.join("Documents", "OnlineFix"), ["{id}", "Stats", "Achievements.ini"], lambda p: _process_online_fix(_ini_parse(p))),
    (os.path.join("Documents", "OnlineFix"), ["{id}", "Achievements.ini"], lambda p: _process_online_fix(_ini_parse(p))),
    (os.path.join("Documents", "EMPRESS"), ["{id}", "remote", "{id}", "achievements.json"], lambda p: _process_goldberg(_json_parse(p))),
]

PROGRAM_DATA_LOCATIONS = [
    ("RLD!", ["{id}", "achievements.ini"], lambda p: _process_rld(_ini_parse(p))),
    (os.path.join("Steam", "Player"), ["{id}", "stats", "achievements.ini"], lambda p: _process_rld(_ini_parse(p))),
    (os.path.join("Steam", "RLD!"), ["{id}", "stats", "achievements.ini"], lambda p: _process_rld(_ini_parse(p))),
    (os.path.join("Steam", "dodi"), ["{id}", "stats", "achievements.ini"], lambda p: _process_rld(_ini_parse(p))),
]


COMPATDATA_ID_PATTERN = re.compile(r"/compatdata/(\d+)/pfx/?$")


def _alternative_object_ids(object_id, wine_prefix):
    # Dishonored
    ids = ["205100", "217980", "31292"] if object_id == "205100" else [object_id]

    # Emulators run from a non-Steam shortcut take the shortcut's app id from
    # Steam's environment, so they save under the prefix's compatdata id instead
    match = COMPATDATA_ID_PATTERN.search(wine_prefix.rstrip("/") + "/")
    if match and match.group(1) not in ids:
        ids.append(match.group(1))

    return ids


def _candidate_files(object_id, wine_prefix):
    drive_c = os.path.join(wine_prefix, "drive_c")
    users_dir = os.path.join(drive_c, "users")

    # Proton prefixes use "steamuser", Hydra/umu prefixes use the Linux username,
    # so every user folder in the prefix is checked.
    user_dirs = [
        os.path.join(users_dir, name)
        for name in (os.listdir(users_dir) if os.path.isdir(users_dir) else [])
        if name != "Public"
    ]

    bases = [(d, USER_LOCATIONS) for d in user_dirs]
    bases.append((os.path.join(users_dir, "Public"), PUBLIC_LOCATIONS))
    bases.append((os.path.join(drive_c, "ProgramData"), PROGRAM_DATA_LOCATIONS))

    seen = set()

    for base, locations in bases:
        for folder, location, parser in locations:
            for oid in _alternative_object_ids(object_id, wine_prefix):
                path = os.path.join(base, folder, *[part.replace("{id}", oid) for part in location])
                real_path = os.path.realpath(path)
                if real_path not in seen and os.path.isfile(path):
                    seen.add(real_path)
                    yield path, parser


def _steam_cache_files(object_id, steam_root):
    pattern = os.path.join(steam_root, "userdata", "*", "config", "librarycache", f"{object_id}.json")
    for path in glob.glob(pattern):
        yield path, lambda p: _process_steam_cache(_json_parse(p))


def get_unlocked_achievements(object_id, wine_prefix, steam_root, logger=None):
    """Returns unlocked achievements as [{"name", "unlockTime"}] (unlockTime in ms)."""
    sources = list(_steam_cache_files(object_id, steam_root))
    if wine_prefix:
        sources += list(_candidate_files(object_id, wine_prefix))

    merged = {}

    for path, parser in sources:
        try:
            achievements = parser(path)
        except Exception as err:
            if logger:
                logger.error(f"Failed to parse achievements file {path}: {err}")
            continue

        if logger:
            logger.info(f"Found {len(achievements)} unlocked achievements in {path}")

        for achievement in achievements:
            name = (achievement.get("name") or "").strip()
            if not name:
                continue
            key = name.upper()
            current = merged.get(key)
            # Keep the earliest unlock time when the same achievement shows up twice
            if current is None or (0 < achievement["unlockTime"] < current["unlockTime"]):
                merged[key] = {"name": name, "unlockTime": achievement["unlockTime"]}

    return list(merged.values())


def find_achievement_files(object_id, wine_prefix):
    """Paths of the emulator files holding the game's achievements in its prefix."""
    if not wine_prefix:
        return []
    return [path for path, _ in _candidate_files(object_id, wine_prefix)]
