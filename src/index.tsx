import { staticClasses } from "@decky/ui";
import {
  addEventListener,
  definePlugin,
  removeEventListener,
  toaster,
} from "@decky/api";
import { useEffect, useMemo } from "react";
import { AppLifetimeNotification } from "@decky/ui/dist/globals/steam-client/GameSessions";
import styles from "./styles/globals.scss";
import {
  useAuthStore,
  useCurrentGame,
  useLibraryStore,
  useNavigationStore,
  usePlaytimeStatus,
  useUserStore,
} from "./stores";
import { api } from "./hydra-api";
import { Home } from "./home";
import { AchievementsOverview } from "./achievements-overview";
import { SaveBackups } from "./save-backups";
import { BackButton } from "./dashboard";
import { useDashboard } from "./stores/dashboard.store";
import { WSClient } from "./ws";
import { composeToastLogo } from "./helpers";
import { GameCloudSaves } from "./game-cloud-saves";
import { AuthGuide } from "./auth-guide";
import {
  backupAndUpload,
  getLibrary,
  isHydraLauncherRunning,
  startAchievementScreenshots,
  stopAchievementScreenshots,
} from "./events";
import { getAuth } from "./events";
import { HydraLogo } from "./components";
import { formatDate } from "./hooks";
import { syncAchievements } from "./achievements";
import { findGame } from "./game-matching";
import { putPlaytime, queuePlaytime, reconcilePlaytime } from "./playtime-sync";
import type {
  AchievementUnlock,
  Game,
  SaveBackupResult,
  User,
} from "./api-types";

function Plugin() {
  const { route, setRoute } = useNavigationStore();
  const { auth } = useAuthStore();

  useEffect(() => {
    if (!auth) {
      setRoute({
        name: "auth-guide",
        params: {},
      });
    } else {
      setRoute({
        name: "home",
        params: {},
      });
    }
  }, [auth, setRoute]);

  const content = useMemo(() => {
    switch (route?.name) {
      case "auth-guide":
        return <AuthGuide />;
      case "game":
        return <GameCloudSaves game={route.params.game as Game} />;
      case "home":
        return <Home />;
      case "achievements":
        return (
          <>
            <BackButton />
            <AchievementsOverview />
          </>
        );
      case "saves":
        return (
          <>
            <BackButton />
            <SaveBackups />
          </>
        );
      default:
        return null;
    }
  }, [route]);

  return (
    <>
      <style>{styles}</style>

      {content}
    </>
  );
}

const PLAYTIME_UPDATE_INTERVAL_IN_SECONDS = 10;
const ACHIEVEMENTS_SYNC_INTERVAL_IN_MS = 30_000;
// A gap longer than this between ticks means the Deck was suspended, which
// should not count as playtime.
const MAX_TICK_GAP_IN_SECONDS = 60;
// Steam adds a session to its playtime only after the game closes
const RECONCILE_DELAY_AFTER_GAME_IN_MS = 60_000;
// Hydra accepts playtime only as fast as real time passes, so what it didn't
// accept yet is retried while nothing else updates the game
const PENDING_PLAYTIME_RETRY_IN_MS = 30 * 60_000;

let updateInterval: NodeJS.Timeout | undefined;
let achievementsInterval: NodeJS.Timeout | undefined;
let lastTick: number;
let trackedAppId: number | null = null;
let trackedGame: Game | null = null;
let trackedStartedAt: Date | null = null;
let reconcileTimeout: NodeJS.Timeout | undefined;
let achievementsSync = Promise.resolve();

const sendPlaytime = (game: Game, seconds: number, startedAt: Date) => {
  if (seconds <= 0) return;

  console.log("Updating playtime", seconds);

  const { setLastUpdate } = usePlaytimeStatus.getState();

  putPlaytime(game.remoteId, seconds, startedAt)
    .then(() => setLastUpdate({ at: new Date(), seconds, status: "sent" }))
    .catch((err) => {
      console.error("Failed to update playtime", err);
      queuePlaytime(game.remoteId, seconds, startedAt);
      setLastUpdate({
        at: new Date(),
        seconds,
        status: "failed",
        error: String(err),
      });
    });
};

// Serialized, as an unlock can trigger a sync while the periodic one runs and
// both would show the same toast
const syncGameAchievements = (game: Game) => {
  achievementsSync = achievementsSync.then(async () => {
    if (await isHydraLauncherRunning()) return;

    await syncAchievements(game).catch((err) => {
      console.error("Failed to sync achievements", err);
    });
  });

  return achievementsSync;
};

const scheduleReconcile = (delayInMs: number) => {
  clearTimeout(reconcileTimeout);
  reconcileTimeout = setTimeout(async () => {
    if (trackedGame || !useAuthStore.getState().auth) return;

    const library = await getLibrary();
    useLibraryStore.getState().setLibrary(library);
    const result = await reconcilePlaytime(library);

    if (result?.pendingSeconds) scheduleReconcile(PENDING_PLAYTIME_RETRY_IN_MS);
  }, delayInMs);
};

const stopTracking = () => {
  clearInterval(updateInterval);
  clearInterval(achievementsInterval);
  updateInterval = undefined;
  achievementsInterval = undefined;
  trackedAppId = null;
  trackedGame = null;
  trackedStartedAt = null;
  useCurrentGame.getState().clearGame();
  stopAchievementScreenshots();
};

const startTracking = (unAppID: number, game: Game) => {
  const { setStartedAt, setObjectId, setRemoteId, setElapsedTimeInMillis } =
    useCurrentGame.getState();

  stopTracking();
  clearTimeout(reconcileTimeout);
  usePlaytimeStatus.getState().reset();

  const startedAt = new Date();
  lastTick = startedAt.getTime();
  trackedAppId = unAppID;
  trackedGame = game;
  trackedStartedAt = startedAt;

  setObjectId(game.objectId);
  setRemoteId(game.remoteId);

  // Achievements are read from Steam game ids, other stores have none on the Deck
  if (game.shop === "steam") {
    startAchievementScreenshots(game.objectId, game.winePrefixPath, game.title);
  }
  setStartedAt(startedAt);

  console.log("Started at", startedAt);

  updateInterval = setInterval(async () => {
    const now = Date.now();
    const secondsSinceLastTick = Math.floor((now - lastTick) / 1_000);

    setElapsedTimeInMillis(now - startedAt.getTime());

    if (secondsSinceLastTick > MAX_TICK_GAP_IN_SECONDS) {
      console.log("Skipping suspended time", secondsSinceLastTick);
      lastTick = now;
      return;
    }

    if (secondsSinceLastTick < PLAYTIME_UPDATE_INTERVAL_IN_SECONDS) return;

    // Advance by whole seconds so the fractions aren't lost on every update
    lastTick += secondsSinceLastTick * 1_000;

    if (await isHydraLauncherRunning()) {
      // Hydra tracks the playtime itself while it's open
      console.log("Hydra is running, skipping playtime update");
      usePlaytimeStatus.getState().setLastUpdate({
        at: new Date(),
        seconds: secondsSinceLastTick,
        status: "skipped-hydra-running",
      });
      return;
    }

    sendPlaytime(game, secondsSinceLastTick, startedAt);
  }, 1_000);

  syncGameAchievements(game);
  achievementsInterval = setInterval(
    () => syncGameAchievements(game),
    ACHIEVEMENTS_SYNC_INTERVAL_IN_MS
  );
};

const onGameStopped = async (game: Game, startedAt: Date) => {
  const { auth } = useAuthStore.getState();
  const { hasActiveSubscription } = useUserStore.getState();

  const isHydraRunning = await isHydraLauncherRunning();

  if (!isHydraRunning) {
    const remainingSeconds = Math.floor((Date.now() - lastTick) / 1_000);

    if (remainingSeconds <= MAX_TICK_GAP_IN_SECONDS) {
      sendPlaytime(game, remainingSeconds, startedAt);
    }
  }

  await syncGameAchievements(game);

  // Check if there's any chance for the accessToken to be expired
  if (
    game.automaticCloudSync &&
    auth &&
    hasActiveSubscription &&
    !isHydraRunning
  ) {
    await backupAndUpload(
      game.objectId,
      game.winePrefixPath,
      auth.accessToken,
      `Automatic Decky Backup from ${formatDate(new Date(), "en")}`
    );

    toaster.toast({
      title: "Backup and upload successful",
      body: "The game has been backed up and uploaded to the cloud",
      logo: composeToastLogo(game.iconUrl),
    });
  }
};

const onAppLifetimeNotification = async (
  notification: AppLifetimeNotification
) => {
  const { unAppID, bRunning } = notification;

  if (!bRunning) {
    // Other apps closing must not stop tracking the current game
    if (unAppID !== trackedAppId || !trackedGame || !trackedStartedAt) {
      // e.g. a game that was already running when the plugin loaded
      if (!trackedGame) scheduleReconcile(RECONCILE_DELAY_AFTER_GAME_IN_MS);
      return;
    }

    const game = trackedGame;
    const startedAt = trackedStartedAt;

    clearInterval(updateInterval);
    clearInterval(achievementsInterval);
    await onGameStopped(game, startedAt);
    stopTracking();
    scheduleReconcile(RECONCILE_DELAY_AFTER_GAME_IN_MS);
    return;
  }

  if (unAppID === trackedAppId) return;

  const library = await getLibrary();
  useLibraryStore.getState().setLibrary(library);

  const game = findGame(library, unAppID);

  if (game) startTracking(unAppID, game);
};

export default definePlugin(() => {
  const { setAuth } = useAuthStore.getState();
  const { setUser } = useUserStore.getState();
  const { setLibrary } = useLibraryStore.getState();
  const { setRoute } = useNavigationStore.getState();

  getAuth()
    .then((auth) => {
      setAuth(auth);

      setRoute({
        name: "home",
        params: {},
      });

      api
        .get<User>("profile/me")
        .json()
        .then((user) => {
          setUser(user);
        });

      getLibrary().then((library) => setLibrary(library));

      // Finds playtime Steam recorded while the plugin wasn't running
      scheduleReconcile(RECONCILE_DELAY_AFTER_GAME_IN_MS);

      WSClient.connect();
    })
    .catch(() => {
      setRoute({
        name: "auth-guide",
        params: {},
      });
    });

  // Desktop Mode shows these as system notifications, Game Mode needs a toast
  const saveBackupListener = addEventListener<[SaveBackupResult]>(
    "save_backup",
    (result) => {
      toaster.toast({ title: result.title, body: result.body });
      useDashboard.getState().load();
    }
  );

  // Sent the moment an achievement file changes, much sooner than the
  // periodic sync, with the screenshot taken of that moment
  const achievementUnlockListener = addEventListener<[AchievementUnlock]>(
    "achievement_unlocked",
    (unlock) => {
      if (trackedGame?.objectId === unlock.objectId) {
        syncGameAchievements(trackedGame);
      }

      useDashboard.getState().loadLatestAchievement();

      if (unlock.screenshot) {
        toaster.toast({
          title: "Screenshot saved",
          body: `${unlock.names.join(", ")}, saved to Pictures/Conquistas and uploading to Google Drive`,
        });
      }
    }
  );

  const { unregister: removeGameExecutionListener } =
    SteamClient.GameSessions.RegisterForAppLifetimeNotifications(
      onAppLifetimeNotification
    );

  return {
    name: "Hydra",
    titleView: <div className={staticClasses.Title}>Hydra</div>,
    content: <Plugin />,
    icon: <HydraLogo />,
    onDismount() {
      removeGameExecutionListener();
      removeEventListener("save_backup", saveBackupListener);
      removeEventListener("achievement_unlocked", achievementUnlockListener);
      stopTracking();
      clearTimeout(reconcileTimeout);

      WSClient.close();
    },
  };
});
