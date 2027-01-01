import { callable } from "@decky/api";
import type {
  Game,
  AchievementUnlock,
  Auth,
  PlaytimeLedger,
  SaveBackupResult,
  SteamShortcut,
  UnlockedAchievement,
} from "./api-types";

export const getAuth = callable<[], Auth>("get_auth");
export const getLibrary = callable<[], Game[]>("get_library");
export const backupAndUpload = callable<
  [string, string | null, string, string],
  void
>("backup_and_upload");
export const isHydraLauncherRunning = callable<[], boolean>(
  "is_hydra_launcher_running"
);
export const downloadGameArtifact = callable<
  [string, string, string, string, string, string | null],
  void
>("download_game_artifact");
export const checkIfLudusaviBinaryExists = callable<[], boolean>(
  "check_if_ludusavi_binary_exists"
);
export const getUnlockedAchievements = callable<
  [string, string | null],
  UnlockedAchievement[]
>("get_unlocked_achievements");
export const getSteamShortcuts = callable<[], SteamShortcut[]>(
  "get_steam_shortcuts"
);
export const getPlaytimeLedger = callable<[], PlaytimeLedger>(
  "get_playtime_ledger"
);
export const savePlaytimeLedger = callable<[PlaytimeLedger], void>(
  "save_playtime_ledger"
);
export const startAchievementScreenshots = callable<
  [string, string | null, string],
  void
>("start_achievement_screenshots");
export const stopAchievementScreenshots = callable<[], void>(
  "stop_achievement_screenshots"
);
export const getAchievementUnlocks = callable<[], AchievementUnlock[]>(
  "get_achievement_unlocks"
);
export const getScreenshot = callable<[string], string | null>(
  "get_screenshot"
);
export const getSaveBackups = callable<[], Record<string, SaveBackupResult>>(
  "get_save_backups"
);
export const isSaveBackupAvailable = callable<[], boolean>(
  "is_save_backup_available"
);
