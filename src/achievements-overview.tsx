import { ButtonItem, PanelSection, PanelSectionRow } from "@decky/ui";
import { useCallback, useEffect, useState } from "react";
import { useLibraryStore } from "./stores";
import { getLibrary } from "./events";
import {
  getAchievementStatuses,
  type AchievementStatus,
  type GameAchievementStatus,
} from "./achievement-status";

const describe = (status: AchievementStatus) => {
  switch (status.kind) {
    case "synced":
      return {
        icon: "✅",
        summary: `${status.unlocked}/${status.total}`,
        detail: status.source,
      };
    case "not-found":
      return {
        icon: "⚠️",
        summary: `0/${status.total}`,
        detail: status.reason,
      };
    case "unsupported":
      return {
        icon: "➖",
        summary: "",
        detail: "Hydra has no achievements for this game",
      };
  }
};

export function AchievementsOverview() {
  const [statuses, setStatuses] = useState<GameAchievementStatus[] | null>(
    null
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const library = await getLibrary();
      useLibraryStore.getState().setLibrary(library);
      setStatuses(await getAchievementStatuses(library));
    } catch (err) {
      console.error("Failed to check achievements", err);
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <PanelSection title="Achievements">
      {!statuses && loading && (
        <PanelSectionRow>
          <span className="diagnostics-result__detail">Checking...</span>
        </PanelSectionRow>
      )}

      {error && (
        <PanelSectionRow>
          <span className="diagnostics-result__detail">
            Could not check achievements: {error}
          </span>
        </PanelSectionRow>
      )}

      {statuses?.length === 0 && (
        <PanelSectionRow>
          <span className="diagnostics-result__detail">
            No Hydra games played on the Deck yet
          </span>
        </PanelSectionRow>
      )}

      {statuses?.map(({ game, status }) => {
        const { icon, summary, detail } = describe(status);

        return (
          <PanelSectionRow key={`${game.shop}:${game.objectId}`}>
            <div className="diagnostics-result">
              <span className="diagnostics-result__title">
                {icon} {game.title}
                {summary && ` · ${summary}`}
              </span>
              <span className="diagnostics-result__detail">{detail}</span>
            </div>
          </PanelSectionRow>
        );
      })}

      {statuses && (
        <PanelSectionRow>
          <ButtonItem layout="below" disabled={loading} onClick={load}>
            {loading ? "Checking..." : "Check achievements again"}
          </ButtonItem>
        </PanelSectionRow>
      )}
    </PanelSection>
  );
}
