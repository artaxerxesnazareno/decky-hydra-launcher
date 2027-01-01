import { create } from "zustand";
import { getLibrary, getSaveBackups } from "../events";
import { getAchievementStatuses } from "../achievement-status";
import {
  getLatestAchievement,
  type LatestAchievement,
} from "../latest-achievement";
import { getPendingPlaytimeSeconds } from "../playtime-sync";
import { useLibraryStore } from "./library.store";
import type { GameAchievementStatus } from "../achievement-status";
import type { SaveBackupResult } from "../api-types";

// What the dashboard shows, loaded once and shared by the home page and the
// detail pages, then refreshed when something changes (e.g. an unlock)
interface DashboardStore {
  latestAchievement: LatestAchievement | null;
  achievementStatuses: GameAchievementStatus[] | null;
  saveBackups: SaveBackupResult[] | null;
  pendingPlaytimeSeconds: number;
  loading: boolean;
  error: string | null;
  load: () => Promise<void>;
  loadLatestAchievement: () => Promise<void>;
}

export const useDashboard = create<DashboardStore>((set, get) => ({
  latestAchievement: null,
  achievementStatuses: null,
  saveBackups: null,
  pendingPlaytimeSeconds: 0,
  loading: false,
  error: null,
  load: async () => {
    if (get().loading) return;
    set({ loading: true, error: null });

    try {
      const library = await getLibrary();
      useLibraryStore.getState().setLibrary(library);

      // Cheap ones first so the summary fills in quickly
      const [saveBackups, pendingPlaytimeSeconds] = await Promise.all([
        getSaveBackups(),
        getPendingPlaytimeSeconds(),
      ]);
      set({
        saveBackups: Object.values(saveBackups).sort((a, b) => b.at - a.at),
        pendingPlaytimeSeconds,
      });

      const [latestAchievement, achievementStatuses] = await Promise.all([
        getLatestAchievement(library),
        getAchievementStatuses(library),
      ]);
      set({ latestAchievement, achievementStatuses });
    } catch (err) {
      console.error("Failed to load the dashboard", err);
      set({ error: String(err) });
    } finally {
      set({ loading: false });
    }
  },
  loadLatestAchievement: async () => {
    const library = await getLibrary();
    set({ latestAchievement: await getLatestAchievement(library) });
  },
}));
