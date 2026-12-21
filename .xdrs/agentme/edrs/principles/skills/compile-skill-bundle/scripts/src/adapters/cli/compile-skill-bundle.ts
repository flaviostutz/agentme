// Compiles skills into flat, zip-able bundles. See ../../../../SKILL.md.
import { defaultDeps, runCli } from './deps';

if (require.main === module) {
  process.exitCode = runCli(process.argv.slice(2), defaultDeps());
}
