// Drives the built page in Chrome: node tests/page.mjs [url]
// Needs `npm run build && npm run preview`, and CHROME if it is not found.
//
// Folders come from the browser's private file system, whose handles behave
// like those of real folders. Only the file dialogs are replaced.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const URL_ = process.argv[2] ?? 'http://localhost:4173/';
const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const chrome = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
  .find((p) => p && existsSync(p));
const browser = await puppeteer.launch({
  executablePath: chrome, headless: true,
  args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
});

/** One check on a fresh page and profile. All of them run at the same time. */
async function check(name, run) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1400, height: 860 });
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  const t = {
    page,
    ready: () => page.waitForFunction(() => document.querySelector('.app.ready') &&
      !document.querySelector('.progress'), { timeout: 30000 }),
    click: async (text, within = 'body') => {
      const ok = await page.evaluate((text, within) => {
        const all = [...document.querySelectorAll(`${within} button, ${within} summary`)];
        const hit = all.find((b) => b.textContent.trim().startsWith(text));
        hit?.click();
        return !!hit;
      }, text, within);
      assert.ok(ok, `no button "${text}"`);
    },
    text: (selector) => page.evaluate((s) =>
      [...document.querySelectorAll(s)].map((e) => e.textContent.trim()), selector),
    until: (test, ...args) => page.waitForFunction(test, { timeout: 20000 }, ...args),
    /** Copies the sample scene to a private folder and fakes the dialogs. */
    folders: () => page.evaluate(async () => {
      const top = await navigator.storage.getDirectory();
      const shot = await top.getDirectoryHandle('Shot', { create: true });
      const files = ['scene.usda', 'layers/lighting.usda', 'layers/animation.usda',
        'layers/layout.usda', 'assets/crate.usda', 'assets/tentacle.usda',
        'assets/tentacle_geo.usda', 'assets/textures/crate.png', 'assets/textures/floor.png'];
      const write = async (path, data) => {
        const parts = path.split('/');
        let dir = shot;
        for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create: true });
        const w = await (await dir.getFileHandle(parts.at(-1), { create: true })).createWritable();
        await w.write(data);
        await w.close();
      };
      for (const f of files) await write(f, await (await fetch(`sample/${f}`)).blob());
      await write('shots/far.usda', `#usda 1.0
def "Win" (references = @X:\\show\\Shot\\assets\\crate.usda@) {}
def "Out" (references = @../../Library/tree.usda@) {}
`);
      window.pickFile = async (...path) => {
        let dir = shot;
        for (const p of path.slice(0, -1)) dir = await dir.getDirectoryHandle(p);
        return dir.getFileHandle(path.at(-1));
      };
      window.showDirectoryPicker = async () => shot;
      window.showOpenFilePicker = async () => [await window.pickFile('scene.usda')];
    }),
  };
  const start = performance.now();
  try {
    await run(t);
    assert.deepEqual(problems, []);
    console.log(`ok    ${name} (${Math.round(performance.now() - start)} ms)`);
  } catch (e) {
    process.exitCode = 1;
    console.log(`FAIL  ${name}\n      ${e.message}\n      ${problems.join('\n      ')}`);
  }
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name.replace(/\W+/g, '-')}.png` });
  await context.close();
}

await Promise.all([
  check('sample scene', async (t) => {
    await t.page.goto(URL_);
    await t.click('Sample scene');
    await t.ready();
    await t.until(() => document.querySelectorAll('.row').length > 1);
    assert.deepEqual(await t.text('.row-name'),
      ['World', 'Floor', 'Looks', 'CrateA', 'CrateB', 'Tentacle', 'Pebbles', 'Ball', 'Lights', 'Cameras']);
    assert.deepEqual(await t.text('.banner'), []);
  }),
  check('click before the page has settled', async (t) => {
    await t.page.evaluateOnNewDocument(() => {
      new MutationObserver((_, seen) => {
        const button = document.querySelector('.actions button:last-child');
        if (button) { seen.disconnect(); button.click(); }
      }).observe(document, { childList: true, subtree: true });
    });
    await t.page.goto(URL_);
    await t.ready();
  }),
  check('single layer', async (t) => {
    await t.page.goto(URL_ + '?url=sample/scene.usda');
    await t.ready();
    await t.click('crate.usda', '.rail');
    await t.until(() => document.querySelector('.badge'));
    await t.until(() => [...document.querySelectorAll('.row-name')].some((r) => r.textContent === 'Crate'));
    await t.page.evaluate(() =>
      [...document.querySelectorAll('.row')].find((r) => r.title === '/Crate/Box').click());
    await t.until(() => document.querySelector('.inspector h1')?.textContent === 'Box');
    assert.ok((await t.text('.prop-name')).includes('faceVertexCounts'));
  }),
  check('variant and mute', async (t) => {
    await t.page.goto(URL_ + '?url=sample/scene.usda');
    await t.ready();
    await t.page.evaluate(() =>
      [...document.querySelectorAll('.row')].find((r) => r.title === '/World/CrateA').click());
    await t.page.waitForSelector('.variant select');
    await t.page.select('.variant select', 'metal');
    await t.until(() => document.querySelector('.variant select')?.value === 'metal' &&
      !document.querySelector('.progress'));
    await t.page.evaluate(() => [...document.querySelectorAll('.rail .tab')]
      .find((r) => r.textContent.includes('animation')).querySelector('.mute').click());
    await t.until(() => ![...document.querySelectorAll('.row')]
      .some((r) => r.querySelector('.row-type').textContent === 'Sphere'));
    assert.equal(await t.page.$eval('.variant select', (s) => s.value), 'metal');
  }),
  check('playback', async (t) => {
    await t.page.goto(URL_ + '?url=sample/scene.usda');
    await t.ready();
    await t.page.click('[aria-label="Play"]');
    await t.until(() => +document.querySelector('.now').value > 10);
    await t.page.click('[aria-label="Pause"]');
  }),
  check('file first, then its folder', async (t) => {
    await t.page.goto(URL_);
    await t.folders();
    await t.click('Open file');
    await t.ready();
    assert.match((await t.text('.banner'))[0], /uses 3 other files/);
    await t.click('Choose folder');
    await t.until(() => document.querySelectorAll('.row').length > 5 && !document.querySelector('.banner'));
    await t.ready();
    // The next time, the page knows the folder and finds everything at once.
    // Loading can be too short to notice, so look for the panel being replaced.
    await t.page.evaluate(() => { document.querySelector('.rail').dataset.old = ''; });
    await t.click('Open file');
    await t.until(() => document.querySelector('.rail:not([data-old])'));
    await t.ready();
    assert.deepEqual(await t.text('.banner'), []);
    await t.page.reload();
    await t.page.waitForSelector('.recent');
    await t.click('scene.usda', '.welcome');
    await t.ready();
    assert.deepEqual(await t.text('.banner'), []);
  }),
  check('folder and foreign paths', async (t) => {
    await t.page.goto(URL_);
    await t.folders();
    await t.click('Open folder');
    await t.ready();
    await t.page.evaluate(() => {
      window.showOpenFilePicker = async () => [await window.pickFile('shots', 'far.usda')];
    });
    await t.click('Open file');
    await t.until(() => document.querySelector('.file').textContent === 'far.usda');
    await t.ready();
    const lost = await t.text('.lost');
    assert.equal(lost.length, 1, lost.join());
    assert.match(lost[0], /tree\.usda.*outside of Shot/);
    assert.ok((await t.text('.rail .tab-name')).includes('crate.usda'));
  }),
  check('without folder access', async (t) => {
    await t.page.evaluateOnNewDocument(() => {
      delete window.showDirectoryPicker;
      delete window.showOpenFilePicker;
    });
    await t.page.goto(URL_);
    assert.match((await t.text('.welcome .note'))[0], /better in Chrome or Edge/);
    const [chooser] = await Promise.all([t.page.waitForFileChooser(), t.click('Open folder')]);
    await chooser.accept([new URL('../public/sample', import.meta.url).pathname.replace(/^\/(\w:)/, '$1')]);
    await t.ready();
    assert.deepEqual(await t.text('.banner'), []);
    assert.equal((await t.text('.row')).length, 10);
  }),
]);
await browser.close();
