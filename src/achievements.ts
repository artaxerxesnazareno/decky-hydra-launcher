import { toaster } from "@decky/api";
import { api } from "./hydra-api";
import { getUnlockedAchievements } from "./events";
import { composeToastLogo } from "./helpers";
import { useAuthStore } from "./stores";
import type {
  AchievementDefinition,
  Game,
  UnlockedAchievement,
} from "./api-types";

// Achievement names already sent to Hydra per game, so the same list is not
// uploaded again on every poll and only new unlocks trigger a toast.
const syncedAchievements = new Map<string, Set<string>>();

export const getAchievementDefinitions = (objectId: string) =>
  api
    .get(`games/steam/${objectId}/achievements`, {
      searchParams: { language: "en" },
    })
    .json<AchievementDefinition[]>()
    .catch(() => [] as AchievementDefinition[]);

// Returns the display names shown, so the diagnostics panel can report them
export const notifyUnlockedAchievements = async (
  game: Game,
  names: string[]
) => {
  const definitions = await getAchievementDefinitions(game.objectId);

  return names.map((name) => {
    const definition = definitions.find(
      (definition) => definition.name.toUpperCase() === name.toUpperCase()
    );
    const displayName = definition?.displayName ?? name;

    toaster.toast({
      title: "Achievement unlocked",
      body: displayName,
      logo: composeToastLogo(definition?.icon ?? game.iconUrl),
    });

    return displayName;
  });
};

export const uploadAchievements = (
  game: Game,
  achievements: UnlockedAchievement[]
) =>
  api.put("profile/games/achievements", {
    json: { id: game.remoteId, achievements },
  });

export const syncAchievements = async (game: Game) => {
  if (!useAuthStore.getState().auth) return;

  const unlocked = await getUnlockedAchievements(
    game.objectId,
    game.winePrefixPath
  );

  const synced = syncedAchievements.get(game.objectId);
  const newlyUnlocked = unlocked
    .map((achievement) => achievement.name)
    .filter((name) => !synced?.has(name.toUpperCase()));

  if (!newlyUnlocked.length) {
    if (!synced) syncedAchievements.set(game.objectId, new Set());
    return;
  }

  await uploadAchievements(game, unlocked);

  syncedAchievements.set(
    game.objectId,
    new Set(unlocked.map((achievement) => achievement.name.toUpperCase()))
  );

  // The first sync of a session only uploads what was already unlocked before
  if (synced) {
    await notifyUnlockedAchievements(game, newlyUnlocked);
  }
};
