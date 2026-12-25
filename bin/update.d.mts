export interface UpdateSummary {
  mode: "auto" | "notify" | "off";
  channel: "latest" | "beta";
  /** Why this installation does not update itself, or null. */
  unavailable: string | null;
  checkedAt: string | null;
  latest: string | null;
  status: string | null;
  message: string | null;
  updatedAt: string | null;
  /** Platforms that must be restarted for their new plugin. */
  restart: string[];
}
export declare function updateSummary(home: string): UpdateSummary;
export declare function cleanUp(home: string, now?: number): string[];
export declare function maybeStartUpdate(kitRoot: string, env?: NodeJS.ProcessEnv): boolean;
