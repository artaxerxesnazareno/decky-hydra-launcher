import { ButtonItem, PanelSection, PanelSectionRow } from "@decky/ui";
import { useCallback, useState } from "react";
import { api } from "./hydra-api";
import {
  getLibrary,
  getSteamShortcuts,
  getUnlockedAchievements,
  isHydraLauncherRunning,
} from "./events";
import { notifyUnlockedAchievements, uploadAchievements } from "./achievements";
import { findGame } from "./game-matching";
import { reconcilePlaytime } from "./playtime-sync";
import { formatDuration } from "./helpers";
import { useCurrentGame, useLibraryStore, usePlaytimeStatus } from "./stores";
import type { Game, UnlockedAchievement, User } from "./api-types";

type CheckStatus = "ok" | "warning" | "error" | "info";

interface CheckResult {
  status: CheckStatus;
  title: string;
  detail: string;
}

const STATUS_ICONS: Record<CheckStatus, string> = {
  ok: "✅",
  warning: "⚠️",
  error: "❌",
  info: "ℹ️",
};

const errorMessage = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

const checkAccount = async (): Promise<CheckResult> => {
  try {
    const user = await api.get("profile/me").json<User>();
    return {
      status: "ok",
      title: "Hydra account",
      detail: `Logged in as ${user.displayName}`,
    };
  } catch (err) {
    return {
      status: "error",
      title: "Hydra account",
      detail: `Could not reach your account: ${errorMessage(err)}`,
    };
  }
};

const checkHydraLauncher = async (): Promise<CheckResult> =>
  (await isHydraLauncherRunning())
    ? {
        status: "info",
        title: "Hydra Launcher",
        detail: "Open, so Hydra tracks playtime and achievements itself",
      }
    : {
        status: "ok",
        title: "Hydra Launcher",
        detail: "Closed, so the plugin tracks playtime and achievements",
      };

const checkPlaytime = (): CheckResult => {
  const { objectId, elapsedTimeInMillis } = useCurrentGame.getState();
  const { lastUpdate, totalSentInSeconds } = usePlaytimeStatus.getState();
  const title = "Playtime";

  if (!objectId) {
    return {
      status: "info",
      title,
      detail:
        "No game running. Start a game from Steam, wait 15 seconds and run the test again.",
    };
  }

  const elapsed = Math.floor(elapsedTimeInMillis / 1_000);

  if (!lastUpdate) {
    return {
      status: "info",
      title,
      detail: `Tracking for ${elapsed}s, first update is sent after 10s`,
    };
  }

  const at = lastUpdate.at.toLocaleTimeString();

  switch (lastUpdate.status) {
    case "sent":
      return {
        status: "ok",
        title,
        detail: `Tracking for ${elapsed}s, ${totalSentInSeconds}s sent to Hydra (last at ${at})`,
      };
    case "skipped-hydra-running":
      return {
        status: "info",
        title,
        detail: `Not sent at ${at} because Hydra is open and tracks it itself`,
      };
    case "failed":
      return {
        status: "error",
        title,
        detail: `Failed to send at ${at}: ${lastUpdate.error}`,
      };
  }
};

const checkPlaytimeSync = async (library: Game[]): Promise<CheckResult> => {
  const title = "Unsynced playtime";

  if (useCurrentGame.getState().objectId) {
    return {
      status: "info",
      title,
      detail:
        "Checked after the current game closes, once Steam adds the session",
    };
  }

  const result = await reconcilePlaytime(library);

  if (!result) {
    return {
      status: "error",
      title,
      detail:
        "Could not compare with Hydra, playtime that failed to send is still queued",
    };
  }

  const synced = result.synced.map(
    ({ game, seconds }) => `${formatDuration(seconds)} of ${game.title}`
  );
  const pending = result.pendingSeconds
    ? ` ${formatDuration(result.pendingSeconds)} more is sent over the next hours, as Hydra only accepts as much playtime as real time has passed.`
    : "";

  if (result.unsynced.length) {
    return {
      status: "warning",
      title,
      detail: `${synced.length ? `Synced ${synced.join(", ")}. ` : ""}${result.unsynced.length} game(s) waiting for you to confirm, see "Unsynced playtime" at the top.${pending}`,
    };
  }

  return {
    status: "ok",
    title,
    detail:
      (synced.length
        ? `Synced ${synced.join(", ")} recorded by Steam while the plugin was off.`
        : result.pendingSeconds
          ? "Nothing Hydra can accept right now."
          : `Steam and Hydra agree for ${result.checked} game(s)`) + pending,
  };
};

export function Diagnostics() {
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<CheckResult[]>([]);

  const runDiagnostics = useCallback(async () => {
    setRunning(true);
    setResults([]);

    const add = (result: CheckResult) =>
      setResults((results) => [...results, result]);

    try {
      add(await checkAccount());
      add(await checkHydraLauncher());
      add(checkPlaytime());

      const library = await getLibrary();
      useLibraryStore.getState().setLibrary(library);

      add(await checkPlaytimeSync(library));

      const shortcuts = await getSteamShortcuts();

      for (const shortcut of shortcuts) {
        const game = findGame(library, shortcut.appId, shortcut.name);

        if (game) {
          add({
            status: "ok",
            title: `Shortcut: ${shortcut.name}`,
            detail: `Linked to "${game.title}"`,
          });
        }
      }

      const unlinked = shortcuts.filter(
        (shortcut) => !findGame(library, shortcut.appId, shortcut.name)
      );

      if (unlinked.length) {
        add({
          status: "info",
          title: "Shortcuts not linked to Hydra",
          detail: `${unlinked.map((shortcut) => shortcut.name).join(", ")}. Playtime is not tracked for these.`,
        });
      }

      let latestUnlock: {
        game: Game;
        achievement: UnlockedAchievement;
      } | null = null;

      for (const game of library.filter((game) => game.winePrefixPath)) {
        const title = `Achievements: ${game.title}`;

        try {
          const achievements = await getUnlockedAchievements(
            game.objectId,
            game.winePrefixPath
          );

          if (!achievements.length) {
            add({
              status: "info",
              title,
              detail: "No unlocked achievements found on the Deck",
            });
            continue;
          }

          await uploadAchievements(game, achievements);

          for (const achievement of achievements) {
            if (
              !latestUnlock ||
              achievement.unlockTime > latestUnlock.achievement.unlockTime
            ) {
              latestUnlock = { game, achievement };
            }
          }

          add({
            status: "ok",
            title,
            detail: `${achievements.length} unlocked, synced to Hydra`,
          });
        } catch (err) {
          add({
            status: "error",
            title,
            detail: `Sync failed: ${errorMessage(err)}`,
          });
        }
      }

      if (latestUnlock) {
        const [displayName] = await notifyUnlockedAchievements(
          latestUnlock.game,
          [latestUnlock.achievement.name]
        );

        add({
          status: "ok",
          title: "Achievement notification",
          detail: `Showed your latest unlock, "${displayName}" from ${latestUnlock.game.title}, the way new unlocks appear while playing`,
        });
      } else {
        add({
          status: "info",
          title: "Achievement notification",
          detail: "No unlocked achievements yet to preview the notification",
        });
      }
    } finally {
      setRunning(false);
    }
  }, []);

  return (
    <PanelSection title="Diagnostics">
      <PanelSectionRow>
        <ButtonItem
          layout="below"
          disabled={running}
          onClick={runDiagnostics}
          description="Checks your account, playtime tracking and Steam shortcuts, syncs playtime Steam recorded while the plugin was off and the achievements found on the Deck."
        >
          {running ? "Testing..." : "Test playtime & achievements"}
        </ButtonItem>
      </PanelSectionRow>

      {results.map((result, index) => (
        <PanelSectionRow key={index}>
          <div className="diagnostics-result">
            <span className="diagnostics-result__title">
              {STATUS_ICONS[result.status]} {result.title}
            </span>
            <span className="diagnostics-result__detail">{result.detail}</span>
          </div>
        </PanelSectionRow>
      ))}
    </PanelSection>
  );
}
