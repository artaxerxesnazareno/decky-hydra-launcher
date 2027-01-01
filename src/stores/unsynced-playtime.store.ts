import { create } from "zustand";
import type { Game } from "../api-types";

// Playtime Steam recorded that Hydra doesn't have, waiting for the user to
// confirm because Steam's total may include hours from before Hydra
export interface UnsyncedPlaytime {
  game: Game;
  seconds: number;
  steamMinutes: number;
  hydraSeconds: number;
  lastPlayedAt: Date;
}

interface UnsyncedPlaytimeStore {
  unsynced: UnsyncedPlaytime[];
  setUnsynced: (unsynced: UnsyncedPlaytime[]) => void;
  remove: (objectId: string) => void;
}

export const useUnsyncedPlaytime = create<UnsyncedPlaytimeStore>((set) => ({
  unsynced: [],
  setUnsynced: (unsynced) => set({ unsynced }),
  remove: (objectId) =>
    set((state) => ({
      unsynced: state.unsynced.filter(
        (item) => item.game.objectId !== objectId
      ),
    })),
}));
