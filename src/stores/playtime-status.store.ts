import { create } from "zustand";

export interface PlaytimeUpdate {
  at: Date;
  seconds: number;
  status: "sent" | "failed" | "skipped-hydra-running";
  error?: string;
}

interface PlaytimeStatusStore {
  lastUpdate: PlaytimeUpdate | null;
  totalSentInSeconds: number;
  setLastUpdate: (update: PlaytimeUpdate) => void;
  reset: () => void;
}

export const usePlaytimeStatus = create<PlaytimeStatusStore>((set) => ({
  lastUpdate: null,
  totalSentInSeconds: 0,
  setLastUpdate: (lastUpdate) =>
    set((state) => ({
      lastUpdate,
      totalSentInSeconds:
        state.totalSentInSeconds +
        (lastUpdate.status === "sent" ? lastUpdate.seconds : 0),
    })),
  reset: () => set({ lastUpdate: null, totalSentInSeconds: 0 }),
}));
