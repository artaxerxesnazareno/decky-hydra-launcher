import os
import subprocess
import json
import tempfile
import decky

from achievements import get_unlocked_achievements
from steam_shortcuts import get_shortcuts
from playtime_ledger import load_ledger, save_ledger

PLUGIN_DIR = decky.DECKY_PLUGIN_DIR
BACKEND_PATH = f"{PLUGIN_DIR}/bin/backend"
STEAM_ROOT = f"{decky.DECKY_USER_HOME}/.local/share/Steam"
LEDGER_PATH = f"{decky.DECKY_PLUGIN_SETTINGS_DIR}/playtime-ledger.json"

class Plugin:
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
