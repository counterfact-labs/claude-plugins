import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cliPin } from './plugin-release.mjs';
import { npxLaunch } from './npx-launch.mjs';

try {
  const flags = process.argv.slice(2);
  for (const flag of flags) {
    if (!['--commit', '--no-pr'].includes(flag)) {
      throw new Error(`Unsupported setup option: ${flag}. Use --commit or --no-pr.`);
    }
  }
  const root = fileURLToPath(new URL('../', import.meta.url));
  const { pin } = cliPin(root);
  // Keep the caller's repository as cwd; the prefix isolates npm from its dependencies.
  const launch = npxLaunch(['-y', '--prefix=' + root, pin, 'ci', 'setup', '--json', ...flags]);
  const result = spawnSync(launch.command, launch.args, { stdio: 'inherit', ...launch.options });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
