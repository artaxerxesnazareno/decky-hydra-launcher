import { getUnlockedAchievements } from "./events";
import { uploadAchievements } from "./achievements";
import {
  fetchRemoteGames,
  gameKey,
  getLinkedSteamApps,
  getSteamPlaytime,
} from "./playtime-sync";
import type { Game, RemoteGame } from "./api-types";

export type AchievementStatus =
  // Hydra has no achievement list for the game, so there's nothing to track
  | { kind: "unsupported" }
  | { kind: "synced"; unlocked: number; total: number; source: string }
  | { kind: "not-found"; total: number; reason: string };

export interface GameAchievementStatus {
  game: Game;
  status: AchievementStatus;
}

const PLATFORM_NAMES: Record<string, string> = {
  hydra: "Hydra",
  steam: "your Steam account",
  epic: "your Epic account",
};

const describeSources = (remote: RemoteGame) => {
  const platforms = Object.entries(
    remote.unlockedAchievementCountByPlatform ?? {}
  )
    .filter(([, count]) => count > 0)
    .map(([platform]) => PLATFORM_NAMES[platform] ?? platform);

  return platforms.length ? `From ${platforms.join(" and ")}` : "Synced";
};

const notFoundReason = (game: Game, remote: RemoteGame) => {
  if (game.shop === "epic") {
    return remote.hasActiveEpicImport
      ? "Epic hasn't reported any unlocks for your account yet"
      : "Epic keeps them online, connect your Epic account in Hydra to import them";
  }

  if (game.shop !== "steam") {
    return `Achievements from ${game.shop} games can't be read on the Deck`;
  }

  return game.winePrefixPath
    ? "No unlocks found in the game's files. It doesn't save achievements in a format Hydra reads"
    : "No unlocks found in Steam's data for this game on the Deck";
};

// Achievements found on the Deck that Hydra doesn't have are uploaded here,
// the same way they are while playing
const syncLocalAchievements = async (game: Game, remote: RemoteGame) => {
  if (game.shop !== "steam") return remote.unlockedAchievementCount;

  const local = await getUnlockedAchievements(
    game.objectId,
    game.winePrefixPath
  ).catch(() => []);

  if (local.length <= remote.unlockedAchievementCount) {
    return remote.unlockedAchievementCount;
  }

  await uploadAchievements(game, local);
  return local.length;
};

const getStatus = async (
  game: Game,
  remote: RemoteGame
): Promise<AchievementStatus> => {
  if (!remote.achievementCount) return { kind: "unsupported" };

  const unlocked = await syncLocalAchievements(game, remote).catch((err) => {
    console.error("Failed to sync achievements", err);
    return remote.unlockedAchievementCount;
  });

  if (unlocked) {
    return {
      kind: "synced",
      unlocked,
      total: remote.achievementCount,
      source:
        unlocked > remote.unlockedAchievementCount
          ? "Just synced from the Deck"
          : describeSources(remote),
    };
  }

  return {
    kind: "not-found",
    total: remote.achievementCount,
    reason: notFoundReason(game, remote),
  };
};

const STATUS_ORDER: Record<AchievementStatus["kind"], number> = {
  "not-found": 0,
  synced: 1,
  unsupported: 2,
};

// Games played on the Deck, through Steam or a non-Steam shortcut
export const getAchievementStatuses = async (
  library: Game[]
): Promise<GameAchievementStatus[]> => {
  const played: Game[] = [];

  for (const [game, appIds] of await getLinkedSteamApps(library)) {
    if (await getSteamPlaytime(appIds)) played.push(game);
  }

  if (!played.length) return [];

  const remoteGames = await fetchRemoteGames();
  const statuses: GameAchievementStatus[] = [];

  for (const game of played) {
    const remote = remoteGames.get(gameKey(game));
    if (remote) statuses.push({ game, status: await getStatus(game, remote) });
  }

  return statuses.sort(
    (a, b) =>
      STATUS_ORDER[a.status.kind] - STATUS_ORDER[b.status.kind] ||
      a.game.title.localeCompare(b.game.title)
  );
};
