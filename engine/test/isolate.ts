// Loaded before every test file (package.json "test"): records the engine writes under the
// kit home (index, usage) go to a temporary directory, never the machine's own ~/.req-kit.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Windows: the temporary directory is often given in its short 8.3 form (C:\Users\RUNNER~1\…),
// while the engine records real paths (C:\Users\runneradmin\…). Tests compare the two, so
// they start from the real one.
if (process.platform === "win32") {
  try {
    const real = fs.realpathSync.native(os.tmpdir());
    process.env.TEMP = real;
    process.env.TMP = real;
  } catch {
    // Keep the system's.
  }
}

// LAOSHI_HOME and LAOSHI_PLATFORM would win over the isolated environment tests expect.
delete process.env.LAOSHI_HOME;
delete process.env.LAOSHI_PLATFORM;
// Running the tests inside an agent platform's chat (Paseo, dsh, 摸高) gives them that chat's
// variables (PASEO_AGENT_ID, DSH_SESSION_ID, AIMAX_SESSION_ID…): the engine would take the
// chat as the pipeline's origin. Tests that need one set it themselves.
for (const name of Object.keys(process.env)) {
  if (/^(PASEO|DSH|AIMAX)_/.test(name)) delete process.env[name];
}
if (!process.env.REQ_KIT_HOME) process.env.REQ_KIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "req-kit-test-home-"));
