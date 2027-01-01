import { toaster } from "@decky/api";
import { api } from "./hydra-api";
import {
  getPlaytimeLedger,
  getSteamShortcuts,
  savePlaytimeLedger,
} from "./events";
import { findGame } from "./game-matching";
import { composeToastLogo, formatDuration } from "./helpers";
import { useUnsyncedPlaytime, type UnsyncedPlaytime } from "./stores";
import type { Game, PlaytimeLedger, RemoteGame } from "./api-types";

// Steam only records whole minutes, so smaller differences are rounding
const MIN_UNSYNCED_SECONDS = 120;
const REMOTE_GAMES_PAGE_SIZE = 100;

export interface PlaytimeSyncResult {
  checked: number;
  synced: { game: Game; seconds: number }[];
  unsynced: UnsyncedPlaytime[];
}

let ledger: Promise<PlaytimeLedger> | undefined;
let reconciling: Promise<PlaytimeSyncResult | null> | undefined;

// The first version keyed Steam games by objectId alone
const migrateLedger = (current: PlaytimeLedger) => {
  for (const [key, baseline] of Object.entries(current.games)) {
    if (key.includes(":")) continue;
    current.games[`steam:${key}`] ??= baseline;
    delete current.games[key];
  }
  return current;
};

const loadLedger = () => {
  ledger ??= getPlaytimeLedger()
    .then(migrateLedger)
    .catch((err) => {
      ledger = undefined;
      throw err;
    });
  return ledger;
};

const saveLedger = async () => savePlaytimeLedger(await loadLedger());

export const putPlaytime = (
  remoteId: string,
  seconds: number,
  lastTimePlayed: Date
) =>
  api.put(`profile/games/${remoteId}`, {
    json: {
      playTimeDeltaInSeconds: seconds,
      lastTimePlayed,
    },
  });

// Keeps playtime that couldn't be sent so it's not lost when offline
export const queuePlaytime = async (
  remoteId: string,
  seconds: number,
  lastTimePlayed: Date
) => {
  const { outbox } = await loadLedger();
  const pending = outbox.find((item) => item.remoteId === remoteId);

  if (pending) {
    pending.seconds += seconds;
    if (lastTimePlayed.toISOString() > pending.lastTimePlayed) {
      pending.lastTimePlayed = lastTimePlayed.toISOString();
    }
  } else {
    outbox.push({
      remoteId,
      seconds,
      lastTimePlayed: lastTimePlayed.toISOString(),
    });
  }

  await saveLedger();
};

// Returns false while anything is still pending, as Hydra's totals are then
// missing that time and comparing them with Steam would send it twice
const flushOutbox = async () => {
  const current = await loadLedger();
  if (!current.outbox.length) return true;

  const remaining = [];

  for (const pending of current.outbox) {
    try {
      await putPlaytime(
        pending.remoteId,
        pending.seconds,
        new Date(pending.lastTimePlayed)
      );
      console.log("Sent queued playtime", pending.seconds);
    } catch (err) {
      console.error("Failed to send queued playtime", err);
      remaining.push(pending);
    }
  }

  current.outbox = remaining;
  await saveLedger();

  return !remaining.length;
};

export const fetchRemoteGames = async () => {
  const games = new Map<string, RemoteGame>();

  for (let skip = 0; ; skip += REMOTE_GAMES_PAGE_SIZE) {
    const page = await api
      .get("profile/games", {
        searchParams: { take: REMOTE_GAMES_PAGE_SIZE, skip },
      })
      .json<RemoteGame[]>();

    for (const game of page) {
      games.set(gameKey(game), game);
    }

    if (page.length < REMOTE_GAMES_PAGE_SIZE) return games;
  }
};

export const gameKey = (game: { shop: string; objectId: string }) =>
  `${game.shop}:${game.objectId}`;

// Every Steam app that launches a Hydra game: the Steam game itself and the
// non-Steam shortcuts, matched the same way tracking matches them
export const getLinkedSteamApps = async (library: Game[]) => {
  const linked = new Map<Game, number[]>();

  const link = (game: Game | undefined, appId: number) => {
    if (!game?.remoteId) return;
    linked.set(game, [...(linked.get(game) ?? []), appId]);
  };

  for (const game of library) {
    if (game.shop === "steam") link(game, Number(game.objectId));
  }

  for (const shortcut of await getSteamShortcuts()) {
    link(findGame(library, shortcut.appId, shortcut.name), shortcut.appId);
  }

  return linked;
};

// The app overview reports 0 minutes for non-Steam shortcuts, but Steam
// does count their playtime and returns it here
export const getSteamPlaytime = async (appIds: number[]) => {
  let minutes = 0;
  let lastPlayedAt = 0;

  for (const appId of appIds) {
    const playtime = await SteamClient.Apps.GetPlaytime(appId).catch(
      () => undefined
    );
    // Steam returns an empty object for games the account doesn't own
    if (!playtime?.nPlaytimeForever) continue;

    minutes += playtime.nPlaytimeForever;
    lastPlayedAt = Math.max(lastPlayedAt, playtime.rtLastTimePlayed ?? 0);
  }

  if (!minutes) return null;

  return {
    minutes,
    lastPlayedAt: new Date(lastPlayedAt * 1_000),
  };
};

const latest = (date: Date, isoDate: string | null) =>
  isoDate && new Date(isoDate) > date ? new Date(isoDate) : date;

/*
 * Steam keeps counting playtime for Steam games and non-Steam shortcuts even
 * when the plugin isn't running, so every time Steam's total grows more than
 * Hydra's, the difference was played without being synced and is sent now.
 * Must not run while a game is being tracked, as Steam only adds the session
 * when the game closes.
 */
const reconcile = async (
  library: Game[]
): Promise<PlaytimeSyncResult | null> => {
  if (!(await flushOutbox())) return null;

  const current = await loadLedger();

  const steamGames = [];

  for (const [game, appIds] of await getLinkedSteamApps(library)) {
    const steam = await getSteamPlaytime(appIds);
    if (steam) steamGames.push({ game, steam });
  }

  const result: PlaytimeSyncResult = {
    checked: steamGames.length,
    synced: [],
    unsynced: [],
  };

  if (steamGames.length) {
    const remoteGames = await fetchRemoteGames();

    for (const { game, steam } of steamGames) {
      const remote = remoteGames.get(gameKey(game));
      if (!remote) continue;

      const baseline = current.games[gameKey(game)];
      const now = Date.now();
      let hydraSeconds = remote.playTimeInSeconds;

      const unsynced: UnsyncedPlaytime = {
        game,
        seconds: 0,
        steamMinutes: steam.minutes,
        hydraSeconds,
        lastPlayedAt: latest(steam.lastPlayedAt, remote.lastTimePlayed),
      };

      if (baseline?.steamMinutes === steam.minutes) {
        // Played through Hydra itself (e.g. launched by Hydra in Desktop Mode),
        // which Steam doesn't count. Only trusted when Steam hasn't started the
        // game since, as Steam may still be about to add that session.
        if (
          hydraSeconds !== baseline.hydraSeconds &&
          steam.lastPlayedAt.getTime() < baseline.at
        ) {
          current.games[gameKey(game)] = { ...baseline, hydraSeconds };
        }
        continue;
      }

      if (!baseline) {
        unsynced.seconds = steam.minutes * 60 - hydraSeconds;

        // Steam's total can include hours from before the game was in Hydra,
        // which is accepted once so everything played is counted from then on
        if (unsynced.seconds < MIN_UNSYNCED_SECONDS) {
          unsynced.seconds = 0;
        }
      } else {
        unsynced.seconds =
          (steam.minutes - baseline.steamMinutes) * 60 -
          (hydraSeconds - baseline.hydraSeconds);

        if (unsynced.seconds < MIN_UNSYNCED_SECONDS) {
          unsynced.seconds = 0;
        } else if (unsynced.seconds > (now - baseline.at) / 1_000) {
          // More than the time since the last comparison can't be real, e.g.
          // Steam's total was reset or synced from another device
          result.unsynced.push(unsynced);
          continue;
        }
      }

      if (unsynced.seconds) {
        try {
          await putPlaytime(
            game.remoteId,
            unsynced.seconds,
            unsynced.lastPlayedAt
          );
        } catch (err) {
          // No baseline is saved so the same difference is found next time
          console.error("Failed to sync unsynced playtime", err);
          continue;
        }

        hydraSeconds += unsynced.seconds;
        result.synced.push({ game, seconds: unsynced.seconds });

        toaster.toast({
          title: "Playtime synced",
          body: `${formatDuration(unsynced.seconds)} of ${game.title} played while the plugin was off`,
          logo: composeToastLogo(game.iconUrl),
        });
      }

      current.games[gameKey(game)] = {
        steamMinutes: steam.minutes,
        hydraSeconds,
        at: now,
      };
    }

    await saveLedger();
  }

  useUnsyncedPlaytime.getState().setUnsynced(result.unsynced);

  return result;
};

export const reconcilePlaytime = (library: Game[]) => {
  reconciling ??= reconcile(library)
    .catch((err) => {
      console.error("Failed to reconcile playtime", err);
      return null;
    })
    .finally(() => {
      reconciling = undefined;
    });

  return reconciling;
};

export const syncUnsyncedPlaytime = async (unsynced: UnsyncedPlaytime) => {
  await putPlaytime(
    unsynced.game.remoteId,
    unsynced.seconds,
    unsynced.lastPlayedAt
  );
  await acceptUnsyncedPlaytime(unsynced, unsynced.seconds);
};

export const ignoreUnsyncedPlaytime = (unsynced: UnsyncedPlaytime) =>
  acceptUnsyncedPlaytime(unsynced, 0);

// From now on only what Steam records after this point counts as unsynced
const acceptUnsyncedPlaytime = async (
  unsynced: UnsyncedPlaytime,
  sentSeconds: number
) => {
  const current = await loadLedger();

  current.games[gameKey(unsynced.game)] = {
    steamMinutes: unsynced.steamMinutes,
    hydraSeconds: unsynced.hydraSeconds + sentSeconds,
    at: Date.now(),
  };

  await saveLedger();
  useUnsyncedPlaytime.getState().remove(unsynced.game.objectId);
};
