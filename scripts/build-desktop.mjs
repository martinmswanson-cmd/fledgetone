/**
 * The desktop app (npm run build:desktop; docs/DESKTOP.md): the full build (with the GPL plugins,
 * as fledgetone.com has them) in desktop/web/, its icon, and where its source is (SOURCE.txt);
 * then, with `--package`, the Windows installer through electron-builder in desktop/dist/.
 *
 * The recordings (about 600 MB) are left out unless FLEDGETONE_DESKTOP_SAMPLES=1: each loads from
 * fledgetone.com the first time it's played and is kept, as on the web. With them in, the app
 * plays every instrument offline from the start, and the installer is that much bigger.
 *
 * Every licence notice travels with the app: the GPL (LICENSE), the name and logo terms
 * (TRADEMARKS.md), the bundled libraries', plugins' and sounds' notices (third-party-licenses.txt,
 * which the Vite build writes, with the desktop shell's own libraries added here), the recordings'
 * credits (fledgetone-samples/README.txt), and Electron's and Chromium's, which electron-builder
 * adds. electron-builder.yml puts them next to the program.
 */
import { execFileSync, execSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { desktopVersion } from './desktopVersion.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const desktop = join(root, 'desktop');
const web = join(desktop, 'web');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const version = desktopVersion(pkg.version);
const withSamples = process.env.FLEDGETONE_DESKTOP_SAMPLES === '1';
const run = (cmd, opts = {}) => execSync(cmd, { stdio: 'inherit', cwd: root, ...opts });

// 1. The web build, with the GPL plugins (this repository publishes their source)
rmSync(web, { recursive: true, force: true });
run(`npm run build -- --outDir=${JSON.stringify(web)} --emptyOutDir`, { env: { ...process.env, VITE_GPL_PLUGINS: '1' } });
if (!withSamples) {
  // (Kept: the credits of the recordings, beside the licences)
  const credits = join(web, 'fledgetone-samples', 'README.txt');
  const keep = existsSync(credits) ? readFileSync(credits) : null;
  rmSync(join(web, 'fledgetone-samples'), { recursive: true, force: true });
  if (keep) {
    mkdirSync(join(web, 'fledgetone-samples'), { recursive: true });
    writeFileSync(credits, keep);
    const fluid = join(root, 'public', 'fledgetone-samples', 'FluidR3-LICENSE.txt');
    if (existsSync(fluid)) copyFileSync(fluid, join(web, 'fledgetone-samples', 'FluidR3-LICENSE.txt'));
  }
}

// 2. Where the source is (GPL-3, section 6): this commit of the repository
let commit = '';
let changed = false;
try {
  commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  changed = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: root, encoding: 'utf8' }).trim() !== '';
} catch {
  // (Not a git checkout: the release's own source link below still names the version)
}
const repo = 'https://github.com/martinmswanson-cmd/fledgetone';
writeFileSync(
  join(web, 'SOURCE.txt'),
  [
    `Fledgetone ${pkg.version} for the desktop (app version ${version})`,
    '',
    'Fledgetone is free software: you can redistribute it and/or modify it under the terms of the',
    'GNU General Public License as published by the Free Software Foundation, either version 3 of',
    'the License, or (at your option) any later version. See LICENSE.txt.',
    '',
    'The complete source code this copy was built from, including the plugins compiled into it, is at:',
    commit ? `  ${repo}/tree/${commit}` : `  ${repo}`,
    // (A build from a checkout with changes not committed says so: release only from a pushed commit)
    ...(changed ? ['  with changes not yet committed there, made where this copy was built.'] : []),
    '',
    'Build it with `npm run build:desktop -- --package` (docs/DESKTOP.md in the source).',
    'The Fledgetone name and logo are not covered by the GPL: see TRADEMARKS.md.',
    '',
  ].join('\n')
);

// 3. The icon (electron-builder makes the Windows .ico from it)
mkdirSync(join(desktop, 'build'), { recursive: true });
copyFileSync(join(root, 'public', 'icon-512.png'), join(desktop, 'build', 'icon.png'));

const size = (p) => (statSync(p).isDirectory() ? readdirSync(p).reduce((n, f) => n + size(join(p, f)), 0) : statSync(p).size);
console.log(`desktop/web/: ${(size(web) / 1e6).toFixed(1)} MB${withSamples ? ' (with the recordings)' : ' (the recordings load from fledgetone.com)'}, version ${version}`);

if (!process.argv.includes('--package')) process.exit(0);

// 4. The desktop shell's own libraries' notices (the updater and what it needs), added to the
// build's list: minified or not, MIT and ISC ask that the notice travel with every copy
run('npm ci --no-audit --no-fund', { cwd: desktop });
const prod = execSync('npm ls --omit=dev --all --parseable', { cwd: desktop, encoding: 'utf8' })
  .split('\n')
  .map((l) => l.trim())
  .filter((l) => l && l !== desktop);
const notices = [...new Set(prod)].sort().map((dir) => {
  const p = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const file = readdirSync(dir).find((f) => /^licen[cs]e(\.(md|txt))?$/i.test(f));
  const text = file ? readFileSync(join(dir, file), 'utf8').trim() : `License: ${p.license ?? 'see package'}`;
  return `${p.name} ${p.version} (${p.license ?? 'unknown licence'}), in the desktop app\n${'='.repeat(60)}\n${text}`;
});
const list = join(web, 'third-party-licenses.txt');
writeFileSync(list, `${readFileSync(list, 'utf8').trimEnd()}\n\n\n${notices.join('\n\n\n')}\n`);

// 4b. The plugin host (desktop/native/fledge-host: plays VST3 plugins installed on the computer),
// built in Release with CMake, and its notices: JUCE under the AGPLv3 (its full text travels as
// LICENSE-AGPL-3.0.txt, see electron-builder.yml), the VST3 SDK's MIT notice, Steinberg's
// trademark, and the libraries inside JUCE's modules that the host is built with. The texts come
// from the JUCE source the build fetched, so they match the version inside the program.
const host = join(desktop, 'native', 'fledge-host');
const cmake = process.env.CMAKE ?? 'cmake';
run(`${cmake} -S . -B build -DCMAKE_BUILD_TYPE=Release`, { cwd: host });
run(`${cmake} --build build --config Release`, { cwd: host });
const juce = join(host, 'build', '_deps', 'juce-src');
const modules = join(juce, 'modules');
const part = (title, file) => `${title}\n${'='.repeat(60)}\n${readFileSync(file, 'utf8').trim()}`;
const hostNotices = [
  [
    'fledge-host (the plugin host), in the desktop app',
    '='.repeat(60),
    "fledge-host is part of Fledgetone (GPL-3.0-or-later). It is built with the JUCE framework, which it",
    'uses under the GNU Affero General Public License, version 3 (LICENSE-AGPL-3.0.txt, next to the',
    "program). The GPL, version 3, section 13 allows the two to be combined; fledge-host's source is in",
    'this repository (SOURCE.txt), in desktop/native/fledge-host.',
    '',
    'VST is a registered trademark of Steinberg Media Technologies GmbH.',
  ].join('\n'),
  part('JUCE (AGPLv3), in the plugin host', join(juce, 'LICENSE.md')),
  part('VST3 SDK (MIT), in the plugin host', join(modules, 'juce_audio_processors_headless', 'format_types', 'VST3_SDK', 'LICENSE.txt')),
  part('zlib, in the plugin host (inside JUCE)', join(modules, 'juce_core', 'zip', 'zlib', 'README')),
  part('libpng, in the plugin host (inside JUCE)', join(modules, 'juce_graphics', 'image_formats', 'pnglib', 'LICENSE')),
  // (The IJG's terms ask that the documentation say this software is based in part on their work)
  part('jpeglib, in the plugin host (inside JUCE): this software is based in part on the work of the Independent JPEG Group', join(modules, 'juce_graphics', 'image_formats', 'jpglib', 'README')),
  part('HarfBuzz, in the plugin host (inside JUCE)', join(modules, 'juce_graphics', 'fonts', 'harfbuzz', 'COPYING')),
  part('SheenBidi (Apache 2.0), in the plugin host (inside JUCE)', join(modules, 'juce_graphics', 'unicode', 'sheenbidi', 'LICENSE')),
];
writeFileSync(list, `${readFileSync(list, 'utf8').trimEnd()}\n\n\n${hostNotices.join('\n\n\n')}\n`);

// 5. The installer (Windows), or with FLEDGETONE_DESKTOP_TARGET=dir a plain folder for this system
const target = process.env.FLEDGETONE_DESKTOP_TARGET === 'dir' ? ['--dir'] : ['--win', 'nsis', '--x64'];
run(`npx electron-builder ${target.join(' ')} --publish ${process.env.FLEDGETONE_DESKTOP_PUBLISH ?? 'never'} -c.extraMetadata.version=${version}`, { cwd: desktop });
