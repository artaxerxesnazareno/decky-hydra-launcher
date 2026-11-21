import type { Game } from "./api-types";

const normalizeTitle = (title: string) =>
  title.toLowerCase().replace(/[^a-z0-9]/g, "");

export const findGame = (
  library: Game[],
  unAppID: number,
  shortcutName?: string
) => {
  const appId = unAppID.toString();

  const game = library.find(
    (game) =>
      game.objectId === appId ||
      game.winePrefixPath?.split("/").includes(appId)
  );

  if (game) return game;

  // Non-Steam shortcuts whose compatdata doesn't match the prefix Hydra knows
  // (e.g. the shortcut was recreated) are matched by their name instead.
  const displayName =
    shortcutName ??
    window.appStore?.GetAppOverviewByAppID(unAppID)?.display_name;

  if (!displayName) return undefined;

  return library.find(
    (game) => normalizeTitle(game.title) === normalizeTitle(displayName)
  );
};
