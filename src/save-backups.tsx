import { ButtonItem, PanelSection, PanelSectionRow } from "@decky/ui";
import { useCallback, useEffect, useState } from "react";
import { getSaveBackups, isSaveBackupAvailable } from "./events";
import { formatDistanceToNow } from "date-fns";
import type { SaveBackupResult } from "./api-types";

const LEVEL_ICONS: Record<SaveBackupResult["level"], string> = {
  success: "☁️",
  warning: "⚠️",
  error: "❌",
};

export function SaveBackups() {
  const [results, setResults] = useState<SaveBackupResult[] | null>(null);
  const [available, setAvailable] = useState(true);

  const load = useCallback(async () => {
    setAvailable(await isSaveBackupAvailable());
    setResults(
      Object.values(await getSaveBackups()).sort((a, b) => b.at - a.at)
    );
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <PanelSection title="Saves">
      {!available && (
        <PanelSectionRow>
          <span className="diagnostics-result__detail">
            Ludusavi or rclone not found in ~/.local/bin, saves aren't backed up
          </span>
        </PanelSectionRow>
      )}

      {available && results?.length === 0 && (
        <PanelSectionRow>
          <span className="diagnostics-result__detail">
            Saves are backed up to the cloud with Ludusavi whenever a game
            closes. Nothing backed up yet.
          </span>
        </PanelSectionRow>
      )}

      {results?.map((result) => (
        <PanelSectionRow key={result.game}>
          <div className="diagnostics-result">
            <span className="diagnostics-result__title">
              {LEVEL_ICONS[result.level]} {result.game}
            </span>
            <span className="diagnostics-result__detail">
              {result.body} ·{" "}
              {formatDistanceToNow(new Date(result.at), { addSuffix: true })}
            </span>
          </div>
        </PanelSectionRow>
      ))}

      {results && results.length > 0 && (
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={load}>
            Refresh
          </ButtonItem>
        </PanelSectionRow>
      )}
    </PanelSection>
  );
}
