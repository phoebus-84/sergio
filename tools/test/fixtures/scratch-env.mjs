/**
 * The environment of a tool a test starts: this one's, with `home` (a scratch
 * folder) for a home and no library or studio folder named, so that the tool
 * finds none of whoever runs the test. `more` is what the test itself says.
 */
export function scratchEnv(home, more = {}) {
  const { AVG_LIBRARY_ROOT: _library, SERGIO_STUDIO_DIR: _studio, CLAUDE_PROJECT_DIR: _project, ...rest } = process.env;
  return { ...rest, HOME: home, USERPROFILE: home, ...more };
}
