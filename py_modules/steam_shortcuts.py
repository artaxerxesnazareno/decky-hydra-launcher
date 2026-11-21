"""
Lists the non-Steam shortcuts from every Steam user's shortcuts.vdf (binary VDF),
used by the diagnostics panel to show which shortcuts match Hydra games.
"""

import glob
import os
import struct


def _parse_binary_vdf(data, i=0):
    result = {}

    while i < len(data):
        value_type = data[i]
        i += 1

        if value_type == 0x08:
            return result, i

        end = data.index(b"\0", i)
        key = data[i:end].decode("utf-8", "replace")
        i = end + 1

        if value_type == 0x00:
            value, i = _parse_binary_vdf(data, i)
        elif value_type == 0x01:
            end = data.index(b"\0", i)
            value = data[i:end].decode("utf-8", "replace")
            i = end + 1
        elif value_type == 0x02:
            value = struct.unpack("<I", data[i:i + 4])[0]
            i += 4
        else:
            raise ValueError(f"Unsupported VDF value type {value_type}")

        result[key] = value

    return result, i


def get_shortcuts(steam_root):
    shortcuts = []

    for path in glob.glob(os.path.join(steam_root, "userdata", "*", "config", "shortcuts.vdf")):
        with open(path, "rb") as f:
            data, _ = _parse_binary_vdf(f.read())

        for shortcut in data.get("shortcuts", {}).values():
            appid = shortcut.get("appid")
            if appid is None:
                continue
            shortcuts.append({
                "appId": appid,
                "name": shortcut.get("AppName") or shortcut.get("appname") or "",
            })

    return shortcuts
