// Error shape of a spawned CLI (gh, az, ...) shared by the connectors through the skill-commons
// library skill. A missing binary surfaces from execFile as ENOENT with an empty stderr, which
// callers would print as a bare "Error: ".
export type SpawnError = Error & { code?: string | number; stderr?: string };

export const spawnFailure = (bin: string, error: unknown): SpawnError => {
  const failure = error as SpawnError;
  if (failure.code !== 'ENOENT') return failure;
  return new Error(`${bin} not found on PATH: install it (see the Pre-flight of the skill)`);
};
