export interface GameArtifact {
  id: string;
  artifactLengthInBytes: number;
  downloadOptionTitle: string | null;
  createdAt: string;
  updatedAt: string;
  hostname: string;
  downloadCount: number;
  label?: string;
}

export interface Auth {
  accessToken: string;
  refreshToken: string;
  tokenExpirationTimestamp: number;
}

export interface GameAssets {
  objectId: string;
  shop: string;
  title: string;
  iconUrl: string;
  libraryHeroImageUrl: string;
  libraryImageUrl: string;
  logoImageUrl: string;
  coverImageUrl: string;
}

export interface Game {
  remoteId: string;
  title: string;
  iconUrl: string;
  objectId: string;
  shop: string;
  winePrefixPath: string | null;
  automaticCloudSync: boolean;
}

export interface User {
  id: string;
  username: string;
  displayName: string;
  profileImageUrl: string;
  subscription?: {
    expiresAt: string | null;
  };
  quirks: {
    backupsPerGameLimit: number;
  };
}

export interface UnlockedAchievement {
  name: string;
  unlockTime: number;
}

export interface AchievementDefinition {
  name: string;
  displayName: string;
  description?: string;
  icon: string;
  hidden: boolean;
}

export interface SteamShortcut {
  appId: number;
  name: string;
}

export interface RemoteGame {
  objectId: string;
  shop: string;
  playTimeInSeconds: number;
  lastTimePlayed: string | null;
  updatedAt?: string;
  achievementCount: number;
  unlockedAchievementCount: number;
  unlockedAchievementCountByPlatform?: Record<string, number>;
  hasActiveEpicImport?: boolean;
}

// Steam's and Hydra's totals for a Steam game when they were last compared
export interface PlaytimeBaseline {
  steamMinutes: number;
  hydraSeconds: number;
  // Found but not accepted by Hydra yet, sent on the next comparisons
  pendingSeconds?: number;
  at: number;
}

export interface PendingPlaytime {
  remoteId: string;
  seconds: number;
  lastTimePlayed: string;
}

export interface PlaytimeLedger {
  games: Record<string, PlaytimeBaseline>;
  // Playtime that failed to send, retried before the next comparison
  outbox: PendingPlaytime[];
}

export interface AchievementUnlock {
  objectId: string;
  title: string;
  names: string[];
  at: number;
  // Where the screenshot of the moment was saved, if one could be taken
  screenshot: string | null;
}

export interface SaveBackupResult {
  level: "success" | "warning" | "error";
  title: string;
  body: string;
  game: string;
  bytes: number;
  at: number;
}
