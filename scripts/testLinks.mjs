import { symlinkSync } from 'node:fs';

/**
 * For the tests: make a link at `path` to `target` (which may not exist). A symbolic link where the
 * system lets this account make one; Windows asks for a privilege most accounts don't have (EPERM),
 * so there a junction, which any account can make. Node calls both links (lstat's isSymbolicLink),
 * and what must never follow one is refused the same way. (Only a link to a folder can be opened
 * through a junction: a test of reading a file through a link needs a real one.)
 */
export function makeLink(target, path) {
  try {
    symlinkSync(target, path);
  } catch (err) {
    if (process.platform !== 'win32' || err.code !== 'EPERM') throw err;
    symlinkSync(target, path, 'junction');
  }
}
