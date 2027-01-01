"""
Takes a screenshot of the game the moment an achievement unlocks, like Hydra
Launcher does, so there's something to remember it by.

Emulators write their achievement file right when an achievement unlocks, so
the running game's files are polled for changes and the screen is captured
through gamescope straight away, before the file is even parsed. If nothing
new was unlocked, the screenshot is thrown away.
"""

import glob
import os
import re
import shutil
import subprocess
import threading
import time
from pathlib import Path

from achievements import find_achievement_files, get_unlocked_achievements

POLL_SECONDS = 0.5
# The achievement file may only be created on the first unlock
RESCAN_SECONDS = 10


class AchievementScreenshots:
    def __init__(self, home, steam_root, on_unlock, logger):
        self.pictures_dir = Path(home) / "Pictures/Conquistas"
        self.steam_root = steam_root
        self.on_unlock = on_unlock
        self.logger = logger
        self.stop_event = None

        uid = os.getuid()
        self.runtime_dir = f"/run/user/{uid}"
        self.env = {
            key: value for key, value in os.environ.items()
            if key not in ("LD_LIBRARY_PATH", "LD_PRELOAD", "PYTHONHOME", "PYTHONPATH")
        }
        self.env["XDG_RUNTIME_DIR"] = self.runtime_dir

    def start(self, object_id, wine_prefix, title):
        self.stop()
        self.stop_event = threading.Event()
        threading.Thread(target=self._watch, args=(object_id, wine_prefix, title, self.stop_event),
                         name="achievement-screenshots", daemon=True).start()

    def stop(self):
        if self.stop_event:
            self.stop_event.set()
            self.stop_event = None

    def _gamescope_display(self):
        # Only exists in Game Mode, where gamescope composes the screen
        for socket in sorted(glob.glob(f"{self.runtime_dir}/gamescope-*")):
            if not socket.endswith(".lock"):
                return os.path.basename(socket)
        return None

    def _take_screenshot(self, path):
        display = self._gamescope_display()
        if not display:
            return False
        try:
            subprocess.run(["/usr/bin/gamescopectl", "screenshot", str(path)], stdin=subprocess.DEVNULL,
                           capture_output=True, timeout=5, env={**self.env, "GAMESCOPE_WAYLAND_DISPLAY": display})
        except (OSError, subprocess.TimeoutExpired) as err:
            self.logger.error(f"Failed to take a screenshot: {err}")
            return False

        # gamescope writes the file after replying
        for _ in range(20):
            if path.exists() and path.stat().st_size > 0:
                return True
            time.sleep(0.1)
        return False

    def _unlocked(self, object_id, wine_prefix):
        return {a["name"].upper(): a["name"]
                for a in get_unlocked_achievements(object_id, wine_prefix, self.steam_root)}

    def _watch(self, object_id, wine_prefix, title, stop_event):
        known = self._unlocked(object_id, wine_prefix)
        mtimes = {}
        last_scan = 0

        while not stop_event.wait(POLL_SECONDS):
            try:
                if time.time() - last_scan > RESCAN_SECONDS:
                    for path in find_achievement_files(object_id, wine_prefix):
                        mtimes.setdefault(path, os.path.getmtime(path))
                    last_scan = time.time()

                changed = False
                for path, mtime in mtimes.items():
                    current = os.path.getmtime(path) if os.path.exists(path) else mtime
                    if current != mtime:
                        mtimes[path] = current
                        changed = True
                if not changed:
                    continue

                shot = Path(f"/tmp/hydra-achievement-{int(time.time() * 1000)}.png")
                has_shot = self._take_screenshot(shot)

                unlocked = self._unlocked(object_id, wine_prefix)
                new_names = [name for key, name in unlocked.items() if key not in known]
                known = unlocked

                if not new_names:
                    shot.unlink(missing_ok=True)
                    continue

                saved = None
                if has_shot:
                    folder = self.pictures_dir / re.sub(r'[\\/:*?"<>|]', "_", title)
                    folder.mkdir(parents=True, exist_ok=True)
                    name = re.sub(r'[\\/:*?"<>|]', "_", ", ".join(new_names))[:100]
                    saved = folder / f"{time.strftime('%Y-%m-%d %H-%M-%S')} {name}.png"
                    shutil.move(str(shot), saved)
                    self.logger.info(f"Achievement screenshot saved to {saved}")

                self.on_unlock({"objectId": object_id, "title": title, "names": new_names,
                                "screenshot": str(saved) if saved else None})
            except Exception as err:
                self.logger.error(f"Achievement watch failed: {err}")
