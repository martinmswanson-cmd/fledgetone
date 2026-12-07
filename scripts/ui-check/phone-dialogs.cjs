// The studio on a phone: nothing widens the page past the screen, so dialogs fit on it. Once the
// menu bar (553 px) and the bottom panel's tabs (577 px) made a 390 px phone's page 569 px wide;
// the browser then laid the page out that wide, and a dialog centred on it ran off the right edge.
// In a real browser, as a 390 x 844 phone (touch, mobile viewport), the studio forced with ?studio:
// - the page is no wider than the screen (document scrollWidth and innerWidth <= 390), and
// - the phone notice, Glissando and Orchestrate dialogs lie within the screen, left and right.
//
//   npx vite --port 5200                 (in another terminal; restart it after editing src/)
//   node scripts/ui-check/phone-dialogs.cjs
//   REVERT=1 node scripts/ui-check/phone-dialogs.cjs    (the page as it was before the fix: should fail)
//
// APP_URL overrides http://localhost:5200/ (?studio is added). SHOTS=dir saves a screenshot of each
// dialog there. Needs Playwright with Chromium. Exit code 0 when every step passes.
let playwright;
try {
  playwright = require('playwright');
} catch {
  playwright = require('/opt/node22/lib/node_modules/playwright');
}
const path = require('path');

const APP = process.env.APP_URL || 'http://localhost:5200/';
const WIDTH = 390;
let failures = 0;
const step = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
  if (!ok) failures++;
};

(async () => {
  const browser = await playwright.chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: WIDTH, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('bosBeatbox.welcomeSeen', 'true');
    } catch {
      // No storage: the welcome shows, and the checks still run under it
    }
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  const url = new URL(APP);
  url.searchParams.set('studio', '');
  await page.goto(url.toString().replace('studio=', 'studio'), { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  // The classes before the fix, put back (to see the check catch it)
  if (process.env.REVERT) await page.addStyleTag({ content: '[role=menubar]{flex-wrap:nowrap!important} [role=tablist][aria-label="Bottom panel tabs"]{overflow-x:visible!important;min-width:auto!important}' });
  await page.waitForTimeout(300);

  const width = () => page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
  const w = await width();
  // (Against the phone's width: a page too wide widens the layout viewport, innerWidth with it)
  step('the page is no wider than the phone', w.scroll <= WIDTH && w.inner <= WIDTH, `scrollWidth ${w.scroll}, innerWidth ${w.inner}`);

  /** The open dialog's left and right edges, or null when none is open. */
  const dialogEdges = () =>
    page.evaluate(() => {
      const d = [...document.querySelectorAll('[role=dialog]')].pop();
      if (!d) return null;
      const r = d.getBoundingClientRect();
      return { name: d.getAttribute('aria-label') || '', left: Math.round(r.left), right: Math.round(r.right) };
    });
  const checkDialog = async (what) => {
    const e = await dialogEdges();
    if (!e) {
      step(`${what} opens`, false);
      return;
    }
    step(`${what} fits on the screen`, e.left >= 0 && e.right <= WIDTH, `"${e.name}" from ${e.left} to ${e.right} px`);
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `phone-${what.replace(/\W+/g, '-').toLowerCase()}.png`) });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
  };

  // The phone notice ("made for a computer"), when it shows
  if (await dialogEdges()) await checkDialog('the phone notice');

  // A song with a piano part, for Glissando and Orchestrate to work on
  await page.evaluate(async () => {
    const { useTimelineStore } = await import('/src/store/timelineStore.ts');
    const T = await import('/src/store/timelineTypes.ts');
    const notes = ['C4', 'E4', 'G4', 'C5'].map((note, i) => ({ id: `n${i}`, note, startOffset: i / 4, duration: '4n', velocity: 0.8 }));
    useTimelineStore.getState().loadProject({
      name: 'Phone',
      bpm: 120,
      swing: 0,
      tempoPoints: [],
      markers: [],
      masterFx: T.DEFAULT_MASTER_FX,
      master: T.defaultMasterSettings(),
      loopRegion: { inBar: 1, outBar: 5, enabled: false },
      tracks: [{ id: 'p', name: 'Piano', color: '#888', instrumentKey: 'piano', isMuted: false, isSoloed: false, isArmed: false, volume: -6, pan: 0, eq: { low: 0, mid: 0, high: 0 }, fx: T.defaultTrackFx(), reverbSend: 0, delaySend: 0 }],
      clips: [{ id: 'c', trackId: 'p', name: 'Chords', startBar: 1, lengthBars: 1, isSelected: false, notes }],
    });
  });
  await page.waitForTimeout(500);
  await page.evaluate(async () => (await import('/src/components/timeline/glissandoDialogStore.ts')).openGlissando('c'));
  await page.waitForTimeout(500);
  await checkDialog('Glissando');
  await page.evaluate(async () => (await import('/src/components/timeline/orchestrateDialogStore.ts')).openOrchestrate('c'));
  await page.waitForTimeout(500);
  await checkDialog('Orchestrate');
  const after = await width();
  step('the page is still no wider than the phone', after.scroll <= WIDTH, `scrollWidth ${after.scroll}`);

  await browser.close();
  console.log(failures ? `${failures} step(s) failed` : 'every step passed');
  process.exit(failures ? 1 : 0);
})();
