// Process entry point of the conduct-redteam-tests scripts.
import { runCli } from './cli';

void runCli(process.argv.slice(2), process.cwd(), {
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
}).then((code) => {
  process.exitCode = code;
});
