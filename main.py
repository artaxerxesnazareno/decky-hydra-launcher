import asyncio
import os
import subprocess
import threading
import json
import tempfile
import decky

from achievements import find_achievement_files, get_unlocked_achievements
from steam_shortcuts import get_shortcuts
from playtime_ledger import load_ledger, save_ledger
from save_backup import SaveBackup
from achievement_screenshots import AchievementScreenshots

PLUGIN_DIR = decky.DECKY_PLUGIN_DIR
BACKEND_PATH = f"{PLUGIN_DIR}/bin/backend"
STEAM_ROOT = f"{decky.DECKY_USER_HOME}/.local/share/Steam"
LEDGER_PATH = f"{decky.DECKY_PLUGIN_SETTINGS_DIR}/playtime-ledger.json"


def _find_hydra_game(library, info):
    prefix = info.get("prefix", "").rstrip("/")
    appid = info.get("appid")

    for game in library:
        if game.get("isDeleted"):
            continue
        game_prefix = (game.get("winePrefixPath") or "").rstrip("/")
        if prefix and game_prefix == prefix:
            return game
        if appid and (game.get("objectId") == appid or f"/compatdata/{appid}/" in game_prefix + "/"):
            return game
    return None


class Plugin:
    async def _main(self):
        loop = asyncio.get_running_loop()

        def on_result(result):
            asyncio.run_coroutine_threadsafe(decky.emit("save_backup", result), loop)

        def achievement_files(info):
            library = json.loads(subprocess.run([BACKEND_PATH, "get-library"], capture_output=True, text=True, check=True).stdout)
            game = _find_hydra_game(library, info)
            if not game or game.get("shop") != "steam":
                return []
            return find_achievement_files(game["objectId"], game.get("winePrefixPath") or info.get("prefix"))

        self.save_backup = SaveBackup(decky.DECKY_USER_HOME, decky.DECKY_PLUGIN_SETTINGS_DIR, STEAM_ROOT,
                                      on_result, achievement_files, decky.logger)

        def on_unlock(unlock):
            if unlock["screenshot"] and self.save_backup.is_available():
                threading.Thread(target=self.save_backup.upload_screenshot, args=(unlock["screenshot"],), daemon=True).start()
            asyncio.run_coroutine_threadsafe(decky.emit("achievement_unlocked", unlock), loop)

        self.achievement_screenshots = AchievementScreenshots(decky.DECKY_USER_HOME, STEAM_ROOT, on_unlock, decky.logger)

        if self.save_backup.is_available():
            self.save_backup.start()
        else:
            decky.logger.info("Ludusavi or rclone not found, save backups are off")

    async def _unload(self):
        if getattr(self, "save_backup", None):
            self.save_backup.stop()
        if getattr(self, "achievement_screenshots", None):
            self.achievement_screenshots.stop()

    async def get_auth(self):
        result = subprocess.run([BACKEND_PATH, "get-auth"], capture_output=True, text=True, check=True)
        return json.loads(result.stdout)
    
    async def get_library(self):
        result = subprocess.run([BACKEND_PATH, "get-library"], capture_output=True, text=True, check=True)
        return json.loads(result.stdout)
    
    async def backup_and_upload(self, object_id: str, wine_prefix: str, access_token: str, label: str):
        subprocess.run([BACKEND_PATH, "backup-and-upload", object_id, wine_prefix, access_token, label], capture_output=True, text=True, check=True)

    async def download_game_artifact(self, object_id: str, download_url: str, object_key: str, home_dir: str, wine_prefix: str, artifact_wine_prefix: str | None):
        subprocess.run([BACKEND_PATH, "download-game-artifact", object_id, download_url, object_key, home_dir, wine_prefix, artifact_wine_prefix or ""], capture_output=True, text=True, check=True)

    async def check_if_ludusavi_binary_exists(self):
        result = subprocess.run([BACKEND_PATH, "check-if-ludusavi-binary-exists"], capture_output=True, text=True, check=True)
        return result.stdout.strip() == "true"

    async def is_hydra_launcher_running(self):
        temp_dir = tempfile.gettempdir()
        lockfile = f"{temp_dir}/hydra-launcher.lock"
        if not os.path.exists(lockfile):
            return False

        # Hydra only removes the lockfile on a clean exit. When it is killed (e.g.
        # switching from Desktop Mode to Game Mode) the lockfile is left behind and
        # the plugin would skip every playtime update until the next reboot.
        if subprocess.run(["pgrep", "-x", "hydralauncher"], capture_output=True).returncode == 0:
            return True

        decky.logger.info("Removing stale Hydra Launcher lockfile")
        try:
            os.remove(lockfile)
        except OSError:
            pass
        return False

    async def get_unlocked_achievements(self, object_id: str, wine_prefix: str | None):
        return get_unlocked_achievements(object_id, wine_prefix, STEAM_ROOT, decky.logger)

    async def get_steam_shortcuts(self):
        return get_shortcuts(STEAM_ROOT)

    async def get_playtime_ledger(self):
        return load_ledger(LEDGER_PATH)

    async def save_playtime_ledger(self, ledger: dict):
        save_ledger(LEDGER_PATH, ledger)

    async def get_save_backups(self):
        return self.save_backup.get_results()

    async def is_save_backup_available(self):
        return self.save_backup.is_available()

    async def start_achievement_screenshots(self, object_id: str, wine_prefix: str | None, title: str):
        self.achievement_screenshots.start(object_id, wine_prefix, title)

    async def stop_achievement_screenshots(self):
        self.achievement_screenshots.stop()
