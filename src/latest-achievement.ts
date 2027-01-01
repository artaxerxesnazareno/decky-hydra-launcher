import { api } from "./hydra-api";
import { getAchievementDefinitions } from "./achievements";
import {
  getAchievementUnlocks,
  getScreenshot,
  getUnlockedAchievements,
} from "./events";
import { getLinkedSteamApps, getSteamPlaytime } from "./playtime-sync";
import type { Game, GameAssets } from "./api-types";

export interface LatestAchievement {
  game: Game;
  displayName: string;
  description?: string;
  iconUrl: string | null;
  unlockedAt: Date;
  // The game at the moment of the unlock, as a data URL
  screenshot: string | null;
  // Shown instead when there's no screenshot
  artworkUrl: string | null;
}

// Unlock times in achievement files and the moment the plugin saw the file
// change are a few seconds apart for the same unlock
const SAME_UNLOCK_TOLERANCE_IN_MS = 5 * 60 * 1_000;

const findLatestUnlock = async (library: Game[]) => {
  let latest: { game: Game; name: string; unlockedAt: number } | null = null;

  for (const [game, appIds] of await getLinkedSteamApps(library)) {
    if (game.shop !== "steam" || !(await getSteamPlaytime(appIds))) continue;

    const unlocked = await getUnlockedAchievements(
      game.objectId,
      game.winePrefixPath
    ).catch(() => []);

    for (const achievement of unlocked) {
      if (!latest || achievement.unlockTime > latest.unlockedAt) {
        latest = {
          game,
          name: achievement.name,
          unlockedAt: achievement.unlockTime,
        };
      }
    }
  }

  return latest;
};

export const getLatestAchievement = async (
  library: Game[]
): Promise<LatestAchievement | null> => {
  const [fromFiles, [record]] = await Promise.all([
    findLatestUnlock(library),
    getAchievementUnlocks(),
  ]);

  const recordGame =
    record &&
    library.find(
      (game) => game.shop === "steam" && game.objectId === record.objectId
    );

  // The plugin's own record has the screenshot, the files know older unlocks
  const useRecord =
    recordGame &&
    (!fromFiles ||
      record.at >= fromFiles.unlockedAt - SAME_UNLOCK_TOLERANCE_IN_MS);

  const latest = useRecord
    ? {
        game: recordGame,
        name: record.names[record.names.length - 1],
        unlockedAt: record.at,
      }
    : fromFiles;

  if (!latest) return null;

  const [definitions, assets, screenshot] = await Promise.all([
    getAchievementDefinitions(latest.game.objectId),
    api
      .get(`games/steam/${latest.game.objectId}`)
      .json<GameAssets | null>()
      .catch(() => null),
    useRecord && record.screenshot
      ? getScreenshot(record.screenshot).catch(() => null)
      : null,
  ]);

  const definition = definitions.find(
    (definition) => definition.name.toUpperCase() === latest.name.toUpperCase()
  );

  return {
    game: latest.game,
    displayName: definition?.displayName ?? latest.name,
    description: definition?.description,
    iconUrl: definition?.icon ?? latest.game.iconUrl,
    unlockedAt: new Date(latest.unlockedAt),
    screenshot,
    artworkUrl: assets?.libraryHeroImageUrl ?? assets?.coverImageUrl ?? null,
  };
};
