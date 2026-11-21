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

const getAchievementDefinitions = (objectId: string) =>
  api
    .get(`games/steam/${objectId}/achievements`, {
      searchParams: { language: "en" },
    })
    .json<AchievementDefinition[]>()
    .catch(() => [] as AchievementDefinition[]);

const notifyUnlockedAchievements = async (game: Game, names: string[]) => {
  const definitions = await getAchievementDefinitions(game.objectId);

  for (const name of names) {
    const definition = definitions.find(
      (definition) => definition.name.toUpperCase() === name.toUpperCase()
    );

    toaster.toast({
      title: "Achievement unlocked",
      body: definition?.displayName ?? name,
      logo: composeToastLogo(definition?.icon ?? game.iconUrl),
    });
  }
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
