import { Button, ButtonItem, PanelSection, PanelSectionRow } from "@decky/ui";
import { formatDistanceToNow } from "date-fns";
import { useNavigationStore } from "./stores";
import { useDashboard } from "./stores/dashboard.store";
import { formatDuration } from "./helpers";

const timeAgo = (date: Date | number) =>
  formatDistanceToNow(date, { addSuffix: true });

export function LatestAchievementCard() {
  const { latestAchievement, loading } = useDashboard();

  if (!latestAchievement) {
    return loading ? null : (
      <PanelSection title="Latest achievement">
        <div className="playtime-description">
          <span>No achievements unlocked on the Deck yet.</span>
          <span>
            When you unlock one, a screenshot of the moment shows up here.
          </span>
        </div>
      </PanelSection>
    );
  }

  const {
    game,
    displayName,
    description,
    iconUrl,
    unlockedAt,
    screenshot,
    artworkUrl,
  } = latestAchievement;
  const background = screenshot ?? artworkUrl;

  return (
    <PanelSection title="Latest achievement">
      <Button className="latest-achievement">
        {background && (
          <img
            src={background}
            className={`latest-achievement__background ${
              screenshot ? "" : "latest-achievement__background--artwork"
            }`}
            alt={game.title}
          />
        )}

        {screenshot && (
          <span className="latest-achievement__badge">📸 The moment</span>
        )}

        <div className="latest-achievement__info">
          {iconUrl && (
            <img
              src={iconUrl}
              className="latest-achievement__icon"
              alt={displayName}
            />
          )}

          <div className="latest-achievement__text">
            <span className="latest-achievement__name">🏆 {displayName}</span>
            {description && (
              <span className="latest-achievement__description">
                {description}
              </span>
            )}
            <span className="latest-achievement__meta">
              {game.title} · {timeAgo(unlockedAt)}
            </span>
          </div>
        </div>
      </Button>
    </PanelSection>
  );
}

function SummaryRow({
  icon,
  title,
  detail,
  route,
}: {
  icon: string;
  title: string;
  detail: string;
  route?: string;
}) {
  const { setRoute } = useNavigationStore();

  return (
    <PanelSectionRow>
      <Button
        className="sync-summary__row"
        onClick={() => route && setRoute({ name: route, params: {} })}
      >
        <span className="sync-summary__icon">{icon}</span>
        <span className="sync-summary__text">
          <span className="sync-summary__title">{title}</span>
          <span className="sync-summary__detail">{detail}</span>
        </span>
        {route && <span className="sync-summary__chevron">›</span>}
      </Button>
    </PanelSectionRow>
  );
}

export function SyncSummary() {
  const {
    pendingPlaytimeSeconds,
    achievementStatuses,
    saveBackups,
    loading,
    load,
  } = useDashboard();

  const playtime = pendingPlaytimeSeconds
    ? {
        icon: "⏳",
        title: "Playtime",
        detail: `${formatDuration(pendingPlaytimeSeconds)} recorded by Steam is being sent to Hydra`,
      }
    : {
        icon: "✅",
        title: "Playtime",
        detail: "Hydra matches what Steam recorded",
      };

  const synced = achievementStatuses?.filter(
    ({ status }) => status.kind === "synced"
  );
  const missing = achievementStatuses?.filter(
    ({ status }) => status.kind === "not-found"
  );
  const unlocked = synced?.reduce(
    (total, { status }) =>
      total + (status.kind === "synced" ? status.unlocked : 0),
    0
  );

  const achievements = !achievementStatuses
    ? { icon: "🏆", detail: loading ? "Checking..." : "Not checked yet" }
    : {
        icon: missing?.length ? "⚠️" : "🏆",
        detail:
          `${unlocked} unlocked in ${synced?.length} game(s)` +
          (missing?.length ? `, ${missing.length} without unlocks` : ""),
      };

  const failedSaves = saveBackups?.filter((result) => result.level === "error");
  const lastSave = saveBackups?.[0];

  const saves = failedSaves?.length
    ? {
        icon: "❌",
        detail: `${failedSaves.length} game(s) didn't reach the cloud`,
      }
    : lastSave
      ? {
          icon: "☁️",
          detail: `${lastSave.game} backed up ${timeAgo(lastSave.at)}`,
        }
      : { icon: "☁️", detail: "Backed up when a game closes" };

  return (
    <PanelSection title="Sync">
      <SummaryRow {...playtime} />
      <SummaryRow
        icon={achievements.icon}
        title="Achievements"
        detail={achievements.detail}
        route="achievements"
      />
      <SummaryRow
        icon={saves.icon}
        title="Saves"
        detail={saves.detail}
        route="saves"
      />
      <PanelSectionRow>
        <ButtonItem layout="below" disabled={loading} onClick={load}>
          {loading ? "Checking..." : "Refresh"}
        </ButtonItem>
      </PanelSectionRow>
    </PanelSection>
  );
}

export function BackButton() {
  const { setRoute } = useNavigationStore();

  return (
    <PanelSection>
      <PanelSectionRow>
        <ButtonItem
          layout="below"
          onClick={() => setRoute({ name: "home", params: {} })}
        >
          ‹ Back
        </ButtonItem>
      </PanelSectionRow>
    </PanelSection>
  );
}
