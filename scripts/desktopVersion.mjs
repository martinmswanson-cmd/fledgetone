/**
 * The desktop app's version, from Fledgetone's (package.json, "2026.10.21" or "2026.10.21-3").
 * The updater (electron-updater) compares versions as semver, where "2026.10.21-3" would be a
 * pre-release that sorts before "2026.10.21" and is skipped. So the third part carries the day and
 * that day's release: 2026.10.21 is 2026.10.2100 and 2026.10.21-3 is 2026.10.2103, which rise in
 * the same order as the releases (n up to 99, as for the Android app: androidVersion.mjs).
 */
export function desktopVersion(version) {
  const m = /^(\d{4})\.(\d{1,2})\.(\d{1,2})(?:-(\d{1,2}))?$/.exec(String(version).trim());
  if (!m) throw new Error(`"${version}" isn't a version like 2026.10.21 or 2026.10.21-3`);
  const [, y, mo, d, n = '0'] = m;
  const month = Number(mo);
  const day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > 31) throw new Error(`"${version}" has no such date`);
  return `${Number(y)}.${month}.${day * 100 + Number(n)}`;
}
