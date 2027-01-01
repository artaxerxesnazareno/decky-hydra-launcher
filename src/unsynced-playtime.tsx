import { ButtonItem, PanelSection, PanelSectionRow } from "@decky/ui";
import { toaster } from "@decky/api";
import { useState } from "react";
import { useUnsyncedPlaytime, type UnsyncedPlaytime } from "./stores";
import { ignoreUnsyncedPlaytime, syncUnsyncedPlaytime } from "./playtime-sync";
import { composeToastLogo, formatDuration } from "./helpers";

function UnsyncedPlaytimeItem({ unsynced }: { unsynced: UnsyncedPlaytime }) {
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (err) {
      console.error("Failed to resolve unsynced playtime", err);
      toaster.toast({
        title: "Could not sync playtime",
        body: String(err),
        logo: composeToastLogo(unsynced.game.iconUrl),
      });
      setBusy(false);
    }
  };

  return (
    <>
      <PanelSectionRow>
        <div className="diagnostics-result">
          <span className="diagnostics-result__title">
            {unsynced.game.title}
          </span>
          <span className="diagnostics-result__detail">
            Steam {formatDuration(unsynced.steamMinutes * 60)}, Hydra{" "}
            {formatDuration(unsynced.hydraSeconds)}, last played{" "}
            {unsynced.lastPlayedAt.toLocaleDateString()}
          </span>
        </div>
      </PanelSectionRow>

      <PanelSectionRow>
        <ButtonItem
          layout="below"
          disabled={busy}
          onClick={() => run(() => syncUnsyncedPlaytime(unsynced))}
        >
          Add {formatDuration(unsynced.seconds)} to Hydra
        </ButtonItem>
      </PanelSectionRow>

      <PanelSectionRow>
        <ButtonItem
          layout="below"
          disabled={busy}
          onClick={() => run(() => ignoreUnsyncedPlaytime(unsynced))}
        >
          Ignore
        </ButtonItem>
      </PanelSectionRow>
    </>
  );
}

export function UnsyncedPlaytimeSection() {
  const { unsynced } = useUnsyncedPlaytime();

  if (!unsynced.length) return null;

  return (
    <PanelSection title="Unsynced playtime">
      <PanelSectionRow>
        <span className="diagnostics-result__detail">
          Steam recorded more playtime than could have been played since Hydra's
          last session, probably hours from before you used Hydra. Add it only
          if you really played it while the plugin was off.
        </span>
      </PanelSectionRow>

      {unsynced.map((item) => (
        <UnsyncedPlaytimeItem key={item.game.objectId} unsynced={item} />
      ))}
    </PanelSection>
  );
}
