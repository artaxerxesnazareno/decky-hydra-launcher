import { toaster } from "@decky/api";
import { api } from "./hydra-api";
import { getPlaytimeLedger, savePlaytimeLedger } from "./events";
import { composeToastLogo, formatDuration } from "./helpers";
import { useUnsyncedPlaytime, type UnsyncedPlaytime } from "./stores";
import type { Game, PlaytimeLedger, RemoteGame } from "./api-types";

// Steam only records whole minutes, so smaller differences are rounding
const MIN_UNSYNCED_SECONDS = 120;
// Hydra and Steam both record when a session started, a few seconds apart
const LAST_PLAYED_TOLERANCE_IN_MS = 5 * 60 * 1_000;
const REMOTE_GAMES_PAGE_SIZE = 100;

export interface PlaytimeSyncResult {
  checked: number;
  synced: { game: Game; seconds: number }[];
  unsynced: UnsyncedPlaytime[];
}

let ledger: Promise<PlaytimeLedger> | undefined;
let reconciling: Promise<PlaytimeSyncResult | null> | undefined;

const loadLedger = () => {
  ledger ??= getPlaytimeLedger().catch((err) => {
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

const fetchRemoteGames = async () => {
  const games = new Map<string, RemoteGame>();

  for (let skip = 0; ; skip += REMOTE_GAMES_PAGE_SIZE) {
    const page = await api
      .get("profile/games", {
        searchParams: { take: REMOTE_GAMES_PAGE_SIZE, skip },
      })
      .json<RemoteGame[]>();

    for (const game of page) {
      if (game.shop === "steam") games.set(game.objectId, game);
    }

    if (page.length < REMOTE_GAMES_PAGE_SIZE) return games;
  }
};

const getSteamPlaytime = (game: Game) => {
  const overview = window.appStore?.GetAppOverviewByAppID(
    Number(game.objectId)
  );
  if (!overview?.minutes_playtime_forever) return null;

  return {
    minutes: overview.minutes_playtime_forever,
    lastPlayedAt: new Date(overview.rt_last_time_played * 1_000),
  };
};

const latest = (date: Date, isoDate: string | null) =>
  isoDate && new Date(isoDate) > date ? new Date(isoDate) : date;

/*
 * Steam keeps counting playtime for Steam games even when the plugin isn't
 * running, so every time Steam's total grows more than Hydra's, the difference
 * was played without being synced and is sent now. Must not run while a game is
 * being tracked, as Steam only adds the session when the game closes.
 */
const reconcile = async (
  library: Game[]
): Promise<PlaytimeSyncResult | null> => {
  if (!(await flushOutbox())) return null;

  const current = await loadLedger();

  const steamGames = library.flatMap((game) => {
    if (game.shop !== "steam" || !game.remoteId) return [];
    const steam = getSteamPlaytime(game);
    return steam ? [{ game, steam }] : [];
  });

  const result: PlaytimeSyncResult = {
    checked: steamGames.length,
    synced: [],
    unsynced: [],
  };

  if (steamGames.length) {
    const remoteGames = await fetchRemoteGames();

    for (const { game, steam } of steamGames) {
      const remote = remoteGames.get(game.objectId);
      if (!remote) continue;

      const baseline = current.games[game.objectId];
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
          current.games[game.objectId] = { ...baseline, hydraSeconds };
        }
        continue;
      }

      if (!baseline) {
        // Steam's total includes hours played before the game was added to
        // Hydra, so the first difference is only synced if the user confirms
        unsynced.seconds = steam.minutes * 60 - hydraSeconds;

        const playedSinceHydra =
          !remote.lastTimePlayed ||
          steam.lastPlayedAt.getTime() >
            new Date(remote.lastTimePlayed).getTime() +
              LAST_PLAYED_TOLERANCE_IN_MS;

        if (unsynced.seconds >= MIN_UNSYNCED_SECONDS && playedSinceHydra) {
          result.unsynced.push(unsynced);
          continue;
        }
      } else {
        unsynced.seconds =
          (steam.minutes - baseline.steamMinutes) * 60 -
          (hydraSeconds - baseline.hydraSeconds);

        if (unsynced.seconds >= MIN_UNSYNCED_SECONDS) {
          // More than the time since the last comparison can't be real, e.g.
          // Steam's total was reset or synced from another device
          if (unsynced.seconds > (now - baseline.at) / 1_000) {
            result.unsynced.push(unsynced);
            continue;
          }

          try {
            await putPlaytime(
              game.remoteId,
              unsynced.seconds,
              unsynced.lastPlayedAt
            );
          } catch (err) {
            // The baseline is kept so the same difference is found next time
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
      }

      current.games[game.objectId] = {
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

  current.games[unsynced.game.objectId] = {
    steamMinutes: unsynced.steamMinutes,
    hydraSeconds: unsynced.hydraSeconds + sentSeconds,
    at: Date.now(),
  };

  await saveLedger();
  useUnsyncedPlaytime.getState().remove(unsynced.game.objectId);
};
