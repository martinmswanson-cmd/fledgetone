/**
 * Run a command with variables set, the same way in every shell (`NAME=value command` is Unix's own:
 * Windows' shell takes NAME=value for a program): package.json's builds use it.
 *
 *   node scripts/with-env.mjs VITE_SINGLE=1 VITE_GPL_PLUGINS=1 npm run build
 */
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const env = { ...process.env };
while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(args[0] ?? '')) {
  const [set] = args.splice(0, 1);
  env[set.slice(0, set.indexOf('='))] = set.slice(set.indexOf('=') + 1);
}
if (!args.length) {
  console.error('with-env: no command given');
  process.exit(2);
}
// npm is a script on Windows (npm.cmd), which can't be started on its own: npm names the program behind it
const npm = args[0] === 'npm' && process.env.npm_execpath;
const [program, rest] = npm ? [process.execPath, [npm, ...args.slice(1)]] : args[0] === 'node' ? [process.execPath, args.slice(1)] : [args[0], args.slice(1)];
const r = spawnSync(program, rest, { stdio: 'inherit', env });
if (r.error) console.error(`with-env: couldn't run ${args[0]} (${r.error.code ?? r.error.message})`);
process.exit(r.status ?? 1);
