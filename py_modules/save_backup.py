"""
Backs up game saves with Ludusavi when a game closes, in Game Mode or Desktop
Mode, and checks they reached the cloud (Ludusavi uploads through rclone when
cloud.synchronize is on in its config). Games Ludusavi doesn't recognize get
their usual save folders copied straight to the cloud. Emulator achievement
files are copied too, so unlocks survive a reinstall.

Ported from the standalone game-save-watcher so it runs inside the plugin.
"""

import json
import os
import re
import struct
import subprocess
import threading
import time
import traceback
from pathlib import Path

POLL_SECONDS = 5
# A non-Steam shortcut and the Wine prefix it starts close together and are the
# same game, so a second backup of it this soon is skipped
DUPLICATE_WINDOW_SECONDS = 180
# App ids of non-Steam shortcuts have the high bit set
SHORTCUT_APP_ID_MIN = 2 ** 31
FALLBACK_DIRS = ["Documents", "Saved Games", "AppData/Roaming", "AppData/LocalLow"]
SOUNDS = {
    "success": "/usr/share/sounds/ocean/stereo/complete-media-burn.oga",
    "warning": "/usr/share/sounds/ocean/stereo/dialog-warning.oga",
    "error": "/usr/share/sounds/ocean/stereo/dialog-error.oga",
}
ICONS = {"success": "cloud-upload", "warning": "dialog-warning", "error": "dialog-error"}
MAPPING_NAME_PATTERN = re.compile(r"^name:\s*(.+?)\s*$", re.M)


def _unquote(value):
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
        return value[1:-1]
    return value


class SaveBackup:
    def __init__(self, home, settings_dir, steam_root, on_result, find_achievement_files, logger):
        self.home = Path(home)
        self.steam_root = Path(steam_root)
        self.on_result = on_result
        self.find_achievement_files = find_achievement_files
        self.logger = logger

        self.ludusavi = str(self.home / ".local/bin/ludusavi")
        self.rclone = str(self.home / ".local/bin/rclone")
        self.remote = "gdrive:SteamDeck-Saves"
        self.backups_dir = self.home / "GameSaves/ludusavi"
        self.log_path = self.home / "GameSaves/watcher.log"
        self.results_path = Path(settings_dir) / "save-backups.json"
        self.screenshots_dir = self.home / "Pictures/Conquistas"
        self.heroic_library = self.home / ".var/app/com.heroicgameslauncher.hgl/config/heroic/store_cache/legendary_library.json"

        uid = os.getuid()
        # Decky's bundled Python sets library paths that break other programs
        self.env = {
            key: value for key, value in os.environ.items()
            if key not in ("LD_LIBRARY_PATH", "LD_PRELOAD", "PYTHONHOME", "PYTHONPATH")
        }
        self.env.update({
            "HOME": str(self.home),
            "XDG_RUNTIME_DIR": f"/run/user/{uid}",
            "DBUS_SESSION_BUS_ADDRESS": f"unix:path=/run/user/{uid}/bus",
        })

        self.lock = threading.Lock()
        self.stop_event = threading.Event()
        self.last_backups = {}
        self.thread = None

    # ---- lifecycle ----

    def start(self):
        self.thread = threading.Thread(target=self._watch, name="save-backup", daemon=True)
        self.thread.start()

    def stop(self):
        self.stop_event.set()

    def is_available(self):
        return os.path.isfile(self.ludusavi) and os.path.isfile(self.rclone)

    def get_results(self):
        try:
            return json.loads(self.results_path.read_text())
        except (OSError, ValueError):
            return {}

    # ---- helpers ----

    def _run(self, args, **kwargs):
        # Ludusavi waits on stdin when it's a socket, as it can be for a plugin
        return subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True,
                              text=True, env=self.env, **kwargs)

    def _log(self, message):
        self.logger.info(f"[saves] {message}")
        try:
            self.log_path.parent.mkdir(parents=True, exist_ok=True)
            with open(self.log_path, "a") as f:
                f.write(f"{time.strftime('%F %T')} [plugin] {message}\n")
        except OSError:
            pass

    def _report(self, level, title, body, game, size=0):
        self._log(f"[{level.upper()}] {title} - {body}")

        result = {"level": level, "title": title, "body": body, "game": game, "bytes": size, "at": int(time.time() * 1000)}

        results = self.get_results()
        results[game] = result
        try:
            tmp_path = self.results_path.with_suffix(".tmp")
            tmp_path.write_text(json.dumps(results))
            os.replace(tmp_path, self.results_path)
        except OSError as err:
            self.logger.error(f"Failed to save backup results: {err}")

        # Desktop Mode has a notification server, Game Mode gets a toast from
        # the plugin through on_result
        try:
            subprocess.Popen(["/usr/bin/paplay", SOUNDS[level]], env=self.env, stdin=subprocess.DEVNULL,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except OSError:
            pass
        try:
            self._run(["/usr/bin/notify-send", "-a", "Backup de saves", "-i", ICONS[level],
                       "-u", "critical" if level == "error" else "normal", title, body], timeout=5)
        except (OSError, subprocess.TimeoutExpired):
            pass

        self.on_result(result)

    # ---- detecting games ----

    def _read_proc(self, pid, name):
        try:
            return Path(f"/proc/{pid}/{name}").read_bytes()
        except OSError:
            return b""

    def _environ(self, pid):
        env = {}
        for item in self._read_proc(pid, "environ").split(b"\0"):
            key, _, value = item.partition(b"=")
            env[key.decode(errors="ignore")] = value.decode(errors="ignore")
        return env

    def _running_games(self):
        games = {}
        for pid in filter(str.isdigit, os.listdir("/proc")):
            argv = [a.decode(errors="ignore") for a in self._read_proc(pid, "cmdline").split(b"\0") if a]
            if not argv:
                continue
            exe = os.path.basename(argv[0])
            if exe == "reaper" and "SteamLaunch" in argv:
                match = next((re.match(r"AppId=(\d+)", a) for a in argv if a.startswith("AppId=")), None)
                if match and match.group(1) != "0":
                    compat = self._environ(pid).get("STEAM_COMPAT_DATA_PATH", "")
                    games[f"steam:{match.group(1)}"] = {"appid": match.group(1), "prefix": f"{compat}/pfx" if compat else ""}
            elif exe == "wineserver":
                prefix = self._environ(pid).get("WINEPREFIX", "").rstrip("/")
                # Steam's own prefixes are covered by its reaper process
                if prefix and "/steamapps/compatdata/" not in prefix:
                    games[f"wine:{prefix}"] = {"prefix": prefix}
        return games

    def _shortcut_names(self):
        names = {}
        for vdf in self.steam_root.glob("userdata/*/config/shortcuts.vdf"):
            data = vdf.read_bytes()
            for match in re.finditer(rb"\x02appid\x00(.{4})", data, re.S):
                appid = struct.unpack("<I", match.group(1))[0]
                name = re.search(rb"\x01AppName\x00([^\x00]*)\x00", data[match.end():match.end() + 2048], re.I)
                if name:
                    names[str(appid)] = name.group(1).decode(errors="ignore")
        return names

    def _heroic_titles(self):
        try:
            library = json.loads(self.heroic_library.read_text()).get("library", [])
        except (OSError, ValueError):
            return {}
        return {game["app_name"]: game["title"] for game in library if game.get("app_name") and game.get("title")}

    def _ludusavi_find(self, *args):
        result = self._run([self.ludusavi, "find", "--api", *args])
        if result.returncode == 0:
            try:
                return next(iter(json.loads(result.stdout)["games"]), None)
            except (ValueError, KeyError):
                pass
        return None

    def _prefix_label(self, prefix):
        # Heroic and the Epic launcher name the folder around "pfx" after the
        # game, either its title or its Epic app name (e.g. "Sugar")
        path = Path(prefix)
        name = path.parent.name if path.name == "pfx" else path.name
        return self._heroic_titles().get(name, name)

    def _identify(self, info):
        """Returns (name in Ludusavi's manifest or None, readable name)."""
        if "appid" in info:
            title = self._ludusavi_find("--steam-id", info["appid"])
            if title:
                return title, title
            label = self._shortcut_names().get(info["appid"], f"steam-{info['appid']}")
        else:
            label = self._prefix_label(info["prefix"])
        return self._ludusavi_find("--normalized", label), label

    # ---- backing up ----

    def _verify_cloud(self, title):
        """Checks the game's local backup folder matches the one in the cloud."""
        for mapping in self.backups_dir.glob("*/mapping.yaml"):
            match = MAPPING_NAME_PATTERN.search(mapping.read_text(errors="ignore"))
            if match and _unquote(match.group(1)) == title:
                folder = mapping.parent
                result = self._run([self.rclone, "check", "--one-way", "--size-only", str(folder),
                                    f"{self.remote}/ludusavi/{folder.name}", "--contimeout", "10s", "--timeout", "30s"])
                detail = result.stderr.strip().splitlines()[-1:] or ["no answer from the cloud (offline?)"]
                return result.returncode == 0, detail[0]
        return False, "local backup folder not found"

    def _copy_fallback(self, info, label):
        users = Path(info.get("prefix", "")) / "drive_c/users/steamuser"
        if not users.is_dir():
            # Launchers and apps started from Steam (Hydra, a browser) aren't
            # games, so this is only logged instead of notifying every time
            self._log(f"{label}: not recognized by Ludusavi and no Wine prefix, nothing to back up")
            return
        safe = re.sub(r'[\\/:*?"<>|]', "_", label)
        failed = []
        for folder in FALLBACK_DIRS:
            src = users / folder
            if src.is_dir():
                result = self._run([self.rclone, "copy", str(src), f"{self.remote}/nao-reconhecidos/{safe}/{folder}",
                                    "--update", "--max-size", "100M", "--exclude", "*[Cc]ache*/**",
                                    "--exclude", "Microsoft/**", "--exclude", "Temp/**",
                                    "--contimeout", "10s", "--timeout", "30s", "--retries", "2"])
                if result.returncode != 0:
                    failed.append(f"{folder}: {result.stderr.strip()[-150:]}")
        if failed:
            self._report("error", f"{label}: upload failed", "; ".join(failed), label)
        else:
            self._report("warning", f"{label}: generic backup uploaded",
                         "Ludusavi doesn't know this game, its usual save folders were copied to the cloud", label)

    def _copy_achievements(self, info, label):
        """Returns how many emulator achievement files reached the cloud, or None on failure."""
        try:
            files = self.find_achievement_files(info)
        except Exception as err:
            self.logger.error(f"Failed to find achievement files: {err}")
            return 0
        if not files:
            return 0

        safe = re.sub(r'[\\/:*?"<>|]', "_", label)
        for path in files:
            # Keeps the path inside the prefix, e.g. users/steamuser/AppData/...
            relative = path.split("/drive_c/", 1)[-1]
            result = self._run([self.rclone, "copyto", path, f"{self.remote}/conquistas/{safe}/{relative}",
                                "--update", "--contimeout", "10s", "--timeout", "30s", "--retries", "2"])
            if result.returncode != 0:
                self.logger.error(f"Failed to upload {path}: {result.stderr.strip()[-200:]}")
                return None
        return len(files)

    def upload_screenshot(self, path):
        """Uploads an achievement screenshot next to the game's achievement files."""
        game = Path(path).parent.name
        result = self._run([self.rclone, "copyto", str(path), f"{self.remote}/conquistas/{game}/prints/{Path(path).name}",
                            "--contimeout", "10s", "--timeout", "60s", "--retries", "3"])
        if result.returncode != 0:
            self._log(f"{game}: screenshot upload failed, retried on the next backup: {result.stderr.strip()[-200:]}")
        return result.returncode == 0

    def _copy_screenshots(self):
        # Catches up on screenshots whose upload failed, e.g. while offline
        if not self.screenshots_dir.is_dir():
            return
        for folder in self.screenshots_dir.iterdir():
            if folder.is_dir():
                self._run([self.rclone, "copy", str(folder), f"{self.remote}/conquistas/{folder.name}/prints",
                           "--update", "--contimeout", "10s", "--timeout", "60s", "--retries", "2"])

    def backup(self, key, info):
        with self.lock:
            label = key
            try:
                title, label = self._identify(info)
                self._log(f"CLOSED: {label} ({key}) -> {title or 'not recognized by Ludusavi'}")

                achievements = self._copy_achievements(info, label)
                self._copy_screenshots()

                if not title:
                    self._copy_fallback(info, label)
                    return

                last = self.last_backups.get(title)
                if last and time.time() - last < DUPLICATE_WINDOW_SECONDS:
                    self._log(f"{title}: already backed up {int(time.time() - last)}s ago")
                    return

                cmd = [self.ludusavi, "backup", "--force", "--api"]
                if info.get("prefix") and os.path.isdir(info["prefix"]):
                    cmd += ["--wine-prefix", info["prefix"]]
                result = self._run(cmd + [title])

                try:
                    overall = json.loads(result.stdout)["overall"]
                    errors = json.loads(result.stdout).get("errors")
                except (ValueError, KeyError):
                    self._report("error", f"{label}: backup failed",
                                 f"Ludusavi exited with {result.returncode}: {(result.stderr or result.stdout).strip()[-200:]}", title)
                    return

                if overall["processedBytes"] == 0:
                    # A shortcut that starts a launcher (e.g. the Epic Games
                    # Launcher) has its saves in the launcher's Wine prefix,
                    # which is backed up when that closes
                    if int(info.get("appid", 0)) >= SHORTCUT_APP_ID_MIN:
                        self._log(f"{label}: no saves outside its launcher's prefix")
                    else:
                        self._report("warning", f"{label}: no saves found", "The game has no saves on the Deck yet", title)
                    return

                if errors:
                    self._report("error", f"{label}: backup error", json.dumps(errors, ensure_ascii=False)[:250], title)
                    return

                ok, detail = self._verify_cloud(title)
                size = overall["processedBytes"]
                readable = f"{size / 1e6:.1f} MB" if size >= 1e6 else f"{max(1, size // 1024)} KB"
                extra = f", plus {achievements} achievement file(s)" if achievements else ""

                if ok and achievements is not None:
                    self.last_backups[title] = time.time()
                    self._report("success", f"{label}: saves in the cloud", f"{readable} saved to Google Drive{extra}", title, size)
                elif ok:
                    self._report("error", f"{label}: achievements didn't reach the cloud",
                                 f"Saves uploaded ({readable}) but the achievement files failed", title, size)
                else:
                    self._report("error", f"{label}: saves did NOT reach the cloud",
                                 f"Backed up locally ({readable}) but the upload failed: {detail[-200:]}", title, size)
            except Exception:
                # The watcher must never die because of one game
                self.logger.error(traceback.format_exc())
                self._report("error", f"{label}: backup bug", traceback.format_exc().strip().splitlines()[-1][:250], label)

    def _watch(self):
        self._log("watcher started")
        active = {}
        while not self.stop_event.is_set():
            try:
                now = self._running_games()
                for key in active.keys() - now.keys():
                    threading.Thread(target=self.backup, args=(key, active[key]), daemon=True).start()
                active = now
            except Exception:
                self.logger.error(traceback.format_exc())
            self.stop_event.wait(POLL_SECONDS)
