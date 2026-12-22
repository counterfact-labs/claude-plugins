import { existsSync } from 'node:fs';
import { win32 } from 'node:path';

/** How to start npx. On Windows npm installs npx as npx.cmd, which spawn cannot run without a shell,
 * so we run npm's own npx-cli.js with the current Node when it sits beside node.exe (the standard layout). */
export function npxLaunch(args, { platform = process.platform, execPath = process.execPath, exists = existsSync } = {}) {
  if (platform !== 'win32') return { command: 'npx', args, options: {} };
  const cli = win32.join(win32.dirname(execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js');
  if (exists(cli)) return { command: execPath, args: [cli, ...args], options: {} };
  // Fallback: npx.cmd through cmd.exe. Every argument is quoted because the plugin folder can contain spaces.
  for (const arg of args) {
    if (/["%^&|<>]/.test(arg)) throw new Error(`Cannot pass ${arg} to npx.cmd safely. Run npx @counterfact-labs/cli ci setup in this repository instead.`);
  }
  // Backslashes before the closing quote are doubled so node.exe does not read the quote as escaped.
  return { command: 'npx.cmd', args: args.map(arg => `"${arg.replace(/(\\+)$/, '$1$1')}"`), options: { shell: true } };
}
