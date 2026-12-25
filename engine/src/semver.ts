// Version ranges (requiredVersion in the config, a platform's supported range).

import fs from "node:fs";
import path from "node:path";
import { KIT_ROOT } from "./locations.js";

export { newer, satisfies } from "../../bin/versions.mjs";

/** Extracts the first semver core (with optional prerelease) from version output like "tool 0.36.0" or "v0.2.2-alpha.2". */
export function extractSemver(raw: string): string | null {
  const m = /\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/.exec(raw);
  return m ? m[1] : null;
}

/** Supported version range declared for a platform in package.json (`reqKit.<platformId>`), or null. */
export function supportedPlatformRange(platformId: string, root: string = KIT_ROOT): string | null {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { reqKit?: Record<string, unknown> };
    const range = pkg.reqKit?.[platformId];
    return typeof range === "string" && range.trim() ? range.trim() : null;
  } catch {
    return null;
  }
}
