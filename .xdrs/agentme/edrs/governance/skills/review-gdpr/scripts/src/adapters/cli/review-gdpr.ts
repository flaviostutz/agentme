import { run } from './cli';

void run(
  process.argv.slice(2),
  { out: (text) => process.stdout.write(text), err: (text) => process.stderr.write(text) },
  process.cwd(),
).then((code) => {
  process.exitCode = code;
});
