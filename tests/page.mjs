// Drives the built page in Chrome: node tests/page.mjs [url]
// BROWSER=firefox does it in Firefox.
// ONLY="some words" runs the checks with these in their name.
// Needs `npm run build && npm run preview`, and CHROME or FIREFOX if it is not found.
//
// Folders come from the browser's private file system, whose handles behave
// like those of real folders. Only the file dialogs are replaced.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { load } from './load.mjs';

const URL_ = process.argv[2] ?? 'http://localhost:4173/';
const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const firefox = process.env.BROWSER === 'firefox';
const program = (firefox
  ? [process.env.FIREFOX, 'C:/Program Files/Mozilla Firefox/firefox.exe', '/usr/bin/firefox', '/Applications/Firefox.app/Contents/MacOS/firefox']
  : [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']).find((p) => p && existsSync(p));
const launch = () => puppeteer.launch({
  browser: firefox ? 'firefox' : 'chrome', executablePath: program, headless: true,
  args: firefox ? [] : ['--no-sandbox', '--enable-unsafe-swiftshader'],
});

/** Firefox has no access to files and folders on disk, and drags without a drop when it is automated. */
const NOT_IN_FIREFOX = /disk|folder|dragging/;
const checks = [];
/** Adds a check, on a fresh page and profile. */
function check(name, run) {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
  if (firefox && NOT_IN_FIREFOX.test(name)) return;
  checks.push((browser) => runCheck(browser, name, run));
}
async function runCheck(browser, name, run) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1400, height: 860 });
  // Firefox says that a file dialog was cancelled as soon as the check takes over from it.
  if (firefox) await page.evaluateOnNewDocument(() => addEventListener('cancel', (e) => e.stopImmediatePropagation(), true));
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  const t = {
    page,
    ready: () => page.waitForFunction(() => document.querySelector('.app.ready') &&
      !document.querySelector('.opening, .progress, [aria-busy=true]'), { timeout: 30000 }),
    /** Clicks a layer in the list on the left, or its eye. */
    layer: (name, part = '.tab-main') => page.evaluate((name, part) => {
      const tab = [...document.querySelectorAll('.rail .tab')].find((t) => t.textContent.trim() === name);
      (tab.querySelector(part) ?? tab).click();
    }, name, part),
    row: async (path) => {
      await page.waitForSelector(`.row[title="${path}"]`);
      await page.$eval(`.row[title="${path}"]`, (r) => r.click());
    },
    /** Waits until the property panel is about something. */
    about: (kind, title) => page.waitForFunction((kind, title) =>
      document.querySelector('.inspector .kind')?.textContent === kind &&
      document.querySelector('.inspector h1')?.textContent === title, { timeout: 20000 }, kind, title),
    /** Types a new value into a number field, a text or a text field. */
    type: async (label, text) => {
      await (await page.waitForSelector(`.inspector [aria-label^="${label}"]`)).click();
      await page.waitForFunction(() => document.activeElement?.matches('.number, textarea'));
      await page.keyboard.down('Control');
      await page.keyboard.press('a');
      await page.keyboard.up('Control');
      await page.keyboard.type(text);
      // Where a value does not fit, there is a large field, in which Enter starts a new line.
      await (await page.$('.dialog textarea') ? t.press('Enter') : page.keyboard.press('Enter'));
    },
    /** Name of the layer that edits go to. */
    target: () => page.$eval('.tab:has(.pencil[aria-pressed=true])', (e) => e.textContent.trim()),
    /** Drags a number field sideways, at the pace of a hand. */
    drag: async (label) => {
      const field = await page.waitForSelector(`.inspector [aria-label="${label}"]`);
      await field.scrollIntoView();
      const box = await field.boundingBox();
      await page.mouse.move(box.x + 12, box.y + 8);
      await page.mouse.down();
      for (let i = 1; i <= 8; ++i) {
        await page.mouse.move(box.x + 12 + i * 6, box.y + 8);
        await new Promise((r) => setTimeout(r, 60));
      }
      await page.mouse.up();
      await page.waitForSelector('.save');
      await t.ready();
    },
    /** Drags from the middle of the 3D view, where the handles are after framing. */
    pull: async (dx, dy, { drop = true, hold = null } = {}) => {
      const box = await (await page.$('.canvas')).boundingBox();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      await page.mouse.move(x - 1, y);
      await page.mouse.move(x, y);
      if (hold) await page.keyboard.down(hold);
      await page.mouse.down();
      for (let i = 1; i <= 8; ++i) {
        await page.mouse.move(x + dx * i / 8, y + dy * i / 8);
        await new Promise((r) => setTimeout(r, 40));
      }
      if (hold) await page.keyboard.up(hold);
      if (drop) await page.mouse.up();
      await t.ready();
    },
    press: async (key) => {
      await page.keyboard.down('Control');
      await page.keyboard.press(key);
      await page.keyboard.up('Control');
    },
    value: (label) => page.$eval(`.inspector [aria-label^="${label}"]`, (e) => e.value || e.textContent),
    /** A file of the private folder, as text. */
    file: (...path) => page.evaluate(async (path) =>
      (await (await window.pickFile(...path)).getFile()).text(), path),
    /** Clicks the empty space at the bottom of a panel, with the mouse. */
    below: async (selector) => {
      const box = await (await page.$(selector)).boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height - 12);
    },
    click: async (text, within = 'body', kind = 'button, summary') => {
      const ok = await page.evaluate((text, within, kind) => {
        const all = [...document.querySelector(within).querySelectorAll(kind)];
        const hit = all.find((b) => b.textContent.trim().startsWith(text));
        hit?.click();
        return !!hit;
      }, text, within, kind);
      assert.ok(ok, `no button "${text}"`);
    },
    /** Clicks a button of a section of the property panel. */
    section: async (title, button) => {
      const ok = await page.evaluate((title, button) => {
        const section = [...document.querySelectorAll('.inspector .section')].find((s) => s.querySelector('summary').textContent.trim().startsWith(title));
        const hit = [...section?.querySelectorAll('button') ?? []].findLast((b) => b.textContent.trim().startsWith(button));
        hit?.click();
        return !!hit;
      }, title, button);
      assert.ok(ok, `no button "${button}" in ${title}`);
    },
    /** Opens the menu of the right mouse button on something. */
    menu: async (selector) => {
      await (await page.waitForSelector(selector)).click({ button: 'right' });
      await page.waitForSelector('.context');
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
    console.log(`FAIL  ${name}\n      ${e.stack.split('\n').slice(0, 9).join('\n      ')}\n      ${problems.join('\n      ')}`);
  }
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name.replace(/\W+/g, '-')}.png` });
  await context.close();
}

check('sample scene', async (t) => {
  await t.page.goto(URL_);
  await t.click('Sample scene');
  await t.ready();
  await t.until(() => document.querySelectorAll('.row').length > 1);
  assert.deepEqual(await t.text('.row-name'),
    ['World', 'Floor', 'Looks', 'CrateA', 'CrateB', 'Tentacle', 'Pebbles', 'Ball', 'Lights', 'Cameras']);
  assert.deepEqual(await t.text('.banner'), []);
});
check('click before the page has settled', async (t) => {
  await t.page.evaluateOnNewDocument(() => {
    new MutationObserver((_, seen) => {
      const button = document.querySelector('.actions button:last-child');
      if (button) { seen.disconnect(); button.click(); }
    }).observe(document, { childList: true, subtree: true });
  });
  await t.page.goto(URL_);
  await t.ready();
});
check('single layer', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  await t.layer('crate.usda');
  await t.until(() => [...document.querySelectorAll('.row-name')].some((r) => r.textContent === 'Crate'));
  await t.row('/Crate/Box');
  await t.about('Selected prim, in crate.usda', 'Box');
  assert.ok((await t.text('.line .name')).includes('faceVertexCounts'));
});
check('selection across layers', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  await t.about('Composed scene', 'scene.usda');
  // Without a prim, a layer selects itself.
  await t.layer('scene.usda');
  await t.about('Selected layer', 'scene.usda');
  assert.deepEqual(await t.text('.row.selected'), []);
  assert.match((await t.text('.inspector .hint'))[0], /Not included here/);
  // The prim stays where the layer has it.
  await t.row('/World/Ball');
  await t.about('Selected prim, in scene.usda', 'Ball');
  await t.layer('animation.usda');
  await t.about('Selected prim, in animation.usda', 'Ball');
  // Where the layer does not have it, the layer gets selected, for good.
  await t.layer('lighting.usda');
  await t.about('Selected layer', 'lighting.usda');
  await t.layer('animation.usda');
  await t.about('Selected layer', 'animation.usda');
  // Empty space: from the prim to the layer, then to the scene.
  await t.row('/World/Ball');
  await t.about('Selected prim, in animation.usda', 'Ball');
  await t.below('.tree');
  await t.about('Selected layer', 'animation.usda');
  await t.below('.rail');
  await t.about('Composed scene', 'scene.usda');
  // Through a reference, the prim has another path in the layer.
  await t.row('/World/CrateB');
  await t.about('Selected prim', 'CrateB');
  await t.layer('crate.usda');
  await t.about('Selected prim, in crate.usda', 'Crate');
  await t.page.keyboard.press('Escape');
  await t.about('Selected layer', 'crate.usda');
  await t.page.keyboard.press('Escape');
  await t.about('Composed scene', 'scene.usda');
});
check('nothing blank between layers', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  await t.about('Composed scene', 'scene.usda');
  await t.page.evaluate(() => {
    window.blank = [];
    window.frames = 0;
    const look = () => {
      ++window.frames;
      if (!document.querySelector('.row')) window.blank.push('rows');
      if (!document.querySelector('.inspector h1')) window.blank.push('details');
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  for (const name of ['scene.usda', 'lighting.usda', 'crate.usda', 'tentacle_geo.usda', 'Composed scene']) {
    await t.layer(name);
    await t.about(name.endsWith('scene') ? 'Composed scene' : 'Selected layer',
      name.endsWith('scene') ? 'scene.usda' : name);
  }
  assert.ok(await t.page.evaluate(() => window.frames) >= 5);
  assert.deepEqual(await t.page.evaluate(() => window.blank), []);
});
check('search', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  await t.page.type('.search input', 'mesh skin');
  await t.until(() => [...document.querySelectorAll('.row:not(.other) .row-name')].map((r) => r.textContent).join() === 'Skin');
  assert.ok((await t.text('.row-name')).includes('Floor'));
  await t.page.keyboard.press('Enter');
  await t.about('Selected prim', 'Skin');
  // What was found stays in sight without the search.
  await t.page.$eval('.search input', (i) => { i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); });
  await t.until(() => !document.querySelector('.row.other'));
  await t.until(() => document.querySelector('.row.selected .row-name')?.textContent === 'Skin');
  await t.page.type('.search input', 'pay');
  await t.until(() => [...document.querySelectorAll('.row:not(.other) .row-name')].map((r) => r.textContent).join() === 'Tentacle');
  // The same words in one layer.
  await t.page.$eval('.search input', (i) => { i.value = 'over'; i.dispatchEvent(new Event('input', { bubbles: true })); });
  await t.layer('scene.usda');
  await t.until(() => [...document.querySelectorAll('.row:not(.other) .row-name')].map((r) => r.textContent).join() === 'Ball');
});
check('folding', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  const count = () => t.page.$$eval('.row', (r) => r.length);
  const at = async (name) => (await t.page.$(`.row[title="${name}"]`));
  await (await at('/World/CrateA')).click({ count: 2 });
  await t.until(() => document.querySelector('.row[title="/World/CrateA/Box"]'));
  assert.equal(await t.page.evaluate(() => getSelection().toString()), '');
  await (await at('/World/CrateA')).click({ count: 2 });
  await t.until(() => !document.querySelector('.row[title="/World/CrateA/Box"]'));
  assert.equal(await count(), 10);
  await (await at('/World/Tentacle')).click({ button: 'right' });
  await t.click('Expand all below', '.context');
  await t.until(() => document.querySelector('.row[title="/World/Tentacle/Rig/Skin"]'));
  assert.equal((await t.text('.context')).length, 0);
  assert.ok(!(await at('/World/CrateA/Box')));
  await (await at('/World')).click({ button: 'right' });
  await t.click('Expand whole', '.context');
  await t.until(() => document.querySelector('.row[title="/World/CrateA/Box"]'));
  await (await at('/World')).click({ button: 'right' });
  await t.click('Collapse all below', '.context');
  await t.until(() => document.querySelectorAll('.row').length === 1);
});
check('help', async (t) => {
  await t.page.goto(URL_);
  await t.click('About', '.top');
  await t.until(() => /26\.11/.test(document.querySelector('.dialog')?.textContent));
  await t.click('Close', '.dialog');
  await t.until(() => !document.querySelector('.dialog'));
  await t.page.keyboard.press('?');
  await t.until(() => /Orbit/.test(document.querySelector('.dialog')?.textContent));
  await t.page.keyboard.press('Escape');
  await t.until(() => !document.querySelector('.dialog'));
});
check('variant and mute', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  await t.row('/World/CrateA');
  await t.page.waitForSelector('[aria-label^="Variant"]');
  // Only the crate itself is read again. The rest of the scene stays.
  await t.page.evaluate(() => {
    window.read = [];
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m.name === 'geometry') window.read.push(...m.args[0]);
      return post.call(this, m, ...rest);
    };
  });
  await t.page.select('[aria-label^="Variant"]', 'metal');
  await t.until(() => document.querySelector('[aria-label^="Variant"]')?.value === 'metal' &&
    !document.querySelector('.progress'));
  await t.ready();
  assert.equal(await t.page.evaluate(() => window.read.length), 1);
  // USD refuses to mute the root layer, so its eye is there but does nothing.
  assert.equal(await t.page.evaluate(() => [...document.querySelectorAll('.rail .tab')]
    .find((r) => r.textContent.trim() === 'scene.usda').querySelector('.mute').ariaDisabled), 'true');
  await t.layer('animation.usda', '.mute');
  await t.until(() => ![...document.querySelectorAll('.row')]
    .some((r) => r.querySelector('.row-type').textContent === 'Sphere'));
  assert.equal(await t.page.$eval('[aria-label^="Variant"]', (s) => s.value), 'metal');
});
check('edit, undo and redirect', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  assert.equal(await t.target(), 'scene.usda');
  await t.type('radius', '0.6');
  await t.until(() => document.querySelector('.save'));
  await t.ready();
  assert.equal(await t.value('radius'), '0.6');
  assert.equal((await t.text('.rail .tab:has(.unsaved)')).join(), 'scene.usda');
  await t.press('z');
  await t.until(() => !document.querySelector('.save'));
  await t.until(() => document.querySelector('.inspector [aria-label="radius"]').value === '0.3');

  // Dragging is one step, however many values it goes through.
  await t.drag('radius');
  assert.ok(+(await t.value('radius')) > 0.35, await t.value('radius'));
  await t.press('z');
  await t.until(() => !document.querySelector('.save'));
  // Metadata of the stage as well.
  await t.page.keyboard.press('Escape');
  await t.about('Composed scene', 'scene.usda');
  await t.drag('metersPerUnit');
  await t.press('z');
  await t.until(() => !document.querySelector('.save'));
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');

  // A weaker layer cannot change what a stronger one says.
  await t.layer('animation.usda', '.pencil');
  await t.until(() => document.querySelector('.tab:has(.pencil[aria-pressed=true])').textContent.trim() === 'animation.usda');
  await t.ready();
  await t.type('primvars:displayColor:', '[(0, 1, 0)]');
  await t.until(() => /scene\.usda is stronger/.test(document.querySelector('.toast')?.textContent));
  assert.match(await t.value('primvars:displayColor:'), /0\.86/);
  await t.click('Change it in scene.usda', '.toast');
  await t.until(() => document.querySelector('.inspector [aria-label^="primvars:displayColor:"]').textContent === '[(0, 1, 0)]');
  await t.ready();
  assert.equal((await t.text('.rail .tab:has(.unsaved)')).join(), 'scene.usda');

  // A mistake stays in the field, to be corrected.
  await t.type('primvars:displayColor:', '[(0, 1');
  await t.until(() => /not a valid color3f/.test(document.querySelector('.text-field .error')?.textContent));
  await t.page.keyboard.press('Escape');
  await t.until(() => !document.querySelector('.text-field'));
  // Two steps back lead to the original.
  await t.press('z');
  await t.until(() => !document.querySelector('.save'));
});
check('edit one layer and its metadata', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  await t.layer('layout.usda');
  await t.about('Selected layer', 'layout.usda');
  // Looking at a layer does not send edits there.
  assert.equal(await t.target(), 'scene.usda');
  assert.ok((await t.text('.inspector header .tag')).includes('read-only'));
  await t.layer('layout.usda', '.pencil');
  await t.page.waitForSelector('.inspector .add .button');
  await t.click('Add', '.metadata');
  await t.click('documentation', '.context');
  await t.until(() => document.querySelector('.inspector [aria-label^="documentation"]'));
  await t.type('documentation', 'Where things stand');
  await t.until(() => /Where things/.test(document.querySelector('.inspector [aria-label^="documentation"]')?.textContent));
  await t.row('/World/Floor');
  await t.about('Selected prim, in layout.usda', 'Floor');
  await (await t.page.$('.row.selected')).click({ button: 'right' });
  await t.click('Delete', '.context');
  await t.until(() => !document.querySelector('.row[title="/World/Floor"]'));
  await t.press('z');
  await t.until(() => document.querySelector('.row[title="/World/Floor"]'));
  // The keys of an animation, one by one.
  await t.click('Always send edits', '.top', 'label');
  await t.layer('animation.usda');
  await t.about('Selected layer', 'animation.usda');
  assert.equal(await t.target(), 'animation.usda');
  await t.row('/World/Ball');
  await t.about('Selected prim, in animation.usda', 'Ball');
  await t.click('49 keys', '.inspector');
  await t.type('xformOp:translate at 5 2', '3');
  await t.until(() => [...document.querySelectorAll('.rail .tab:has(.unsaved)')].map((e) => e.textContent.trim()).join() === 'animation.usda,layout.usda');
});
check('save to disk', async (t) => {
  await t.page.goto(URL_);
  await t.folders();
  await t.click('Open folder');
  await t.ready();
  const before = await t.file('layers', 'animation.usda');
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  await t.type('radius', '0.6');
  await t.until(() => document.querySelector('.save'));
  await t.ready();
  assert.doesNotMatch(await t.file('scene.usda'), /radius/);
  await t.press('s');
  await t.until(() => /USD files on disk/.test(document.querySelector('.dialog')?.textContent));
  assert.deepEqual(await t.text('.save-list li'), ['scene.usda']);
  if (SHOTS) await t.page.screenshot({ path: `${SHOTS}/save-dialog.png` });
  await t.click('Overwrite', '.dialog');
  await t.until(() => /Saved scene\.usda/.test(document.querySelector('.toast')?.textContent));
  assert.deepEqual(await t.text('.save'), []);
  assert.match(await t.file('scene.usda'), /^#usda 1\.0[^]*double radius = 0\.6/);
  assert.equal(await t.file('layers', 'animation.usda'), before);
  // Once agreed to, it just saves.
  await t.type('radius', '0.7');
  await t.until(() => document.querySelector('.save'));
  await t.press('s');
  await t.until(() => !document.querySelector('.save'));
  assert.match(await t.file('scene.usda'), /double radius = 0\.7/);
  // Unless another program got there first.
  await t.page.evaluate(async () => {
    const w = await (await window.pickFile('scene.usda')).createWritable();
    await w.write('#usda 1.0\n# mine\n');
    await w.close();
  });
  await t.type('radius', '0.8');
  await t.until(() => document.querySelector('.save'));
  await t.press('s');
  await t.until(() => /changed by another program/.test(document.querySelector('.dialog')?.textContent));
  assert.match(await t.file('scene.usda'), /# mine/);
  await t.click('Cancel', '.dialog');
  // Another scene would drop the change, so that has to be confirmed.
  await t.click('Open the sample scene', '.top');
  await t.until(() => /Discard/.test(document.querySelector('.dialog')?.textContent));
  await t.click('Keep editing', '.dialog');
  await t.until(() => !document.querySelector('.dialog'));
  assert.equal(await t.value('radius'), '0.8');
  await t.click('Open the sample scene', '.top');
  await t.until(() => document.querySelector('.dialog'));
  await t.click('Discard', '.dialog');
  await t.until(() => /sample/.test(document.querySelector('.title')?.textContent) && !document.querySelector('.save'));
  await t.ready();
});
check('save as download', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  await t.page.evaluate(() => {
    const make = URL.createObjectURL;
    URL.createObjectURL = (b) => { void b.text().then((x) => { window.saved = x; }); return make.call(URL, b); };
    HTMLAnchorElement.prototype.click = function () { window.savedAs = this.download; };
  });
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  await t.type('radius', '0.6');
  await t.until(() => document.querySelector('.save'));
  await t.press('s');
  await t.until(() => document.querySelector('.dialog'));
  await t.click('Download', '.dialog');
  await t.until(() => window.savedAs === 'scene.usda' && /radius = 0\.6/.test(window.saved));
  await t.until(() => !document.querySelector('.save'));
});
check('edit one layer while looking at another', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  await t.row('/World/CrateB');
  await t.about('Selected prim', 'CrateB');
  await t.layer('crate.usda');
  await t.about('Selected prim, in crate.usda', 'Crate');
  // References and variants can be read, and changed in the target.
  assert.deepEqual(await t.page.$$eval('[aria-label="Variant finish"] option', (o) => o.map((x) => x.textContent)),
    ['not set here', 'metal', 'wood']);
  await t.row('/Crate/Box');
  await t.about('Selected prim, in crate.usda', 'Box');
  await t.page.select('[aria-label="subdivisionScheme"]', 'catmullClark');
  await t.until(() => /Changed in scene\.usda\. You are looking at crate\.usda/.test(document.querySelector('.toast')?.textContent));
  assert.equal(await t.page.$eval('[aria-label="subdivisionScheme"]', (e) => e.value), 'none');
  assert.equal((await t.text('.rail .tab:has(.unsaved)')).join(), 'scene.usda');
  await t.press('z');
  await t.until(() => !document.querySelector('.save'));
  // A referenced layer can be the target, too, and then changes both crates.
  await t.layer('crate.usda', '.pencil');
  await t.until(() => document.querySelector('.tab:has(.pencil[aria-pressed=true])').textContent.trim() === 'crate.usda');
  await t.ready();
  await t.page.select('[aria-label="subdivisionScheme"]', 'catmullClark');
  await t.until(() => document.querySelector('.save'));
  await t.ready();
  assert.equal((await t.text('.rail .tab:has(.unsaved)')).join(), 'crate.usda');
  assert.equal(await t.page.$eval('[aria-label="subdivisionScheme"]', (e) => e.value), 'catmullClark');
  // What does not come from there is read-only, and says why.
  await t.layer('Composed scene');
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  assert.match(await t.page.$eval('.inspector header .tag[title]', (e) => e.title), /crate\.usda, which this prim does not come from/);
});
check('reload from disk', async (t) => {
  await t.page.goto(URL_);
  await t.folders();
  await t.click('Open folder');
  await t.ready();
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  await t.layer('layout.usda', '.mute');
  await t.ready();
  await t.layer('layout.usda', '.mute');
  await t.layer('scene.usda');
  await t.about('Selected prim, in scene.usda', 'Ball');
  const write = (from, to) => t.page.evaluate(async (from, to) => {
    const file = await window.pickFile('scene.usda');
    const text = await (await file.getFile()).text();
    const w = await file.createWritable();
    await w.write(text.replace(from, to));
    await w.close();
  }, from, to);
  await t.page.evaluate(() => { document.querySelector('.rail').dataset.old = ''; });
  await write('0.86, 0.3, 0.42', '0.1, 0.2, 0.3');
  await t.click('Reload from disk', '.top');
  await t.until(() => /0\.1, 0\.2, 0\.3/.test(document.querySelector('.inspector [aria-label^="primvars:displayColor:"], .inspector .value')?.textContent));
  await t.about('Selected prim, in scene.usda', 'Ball');
  assert.ok(await t.page.$('.rail[data-old]'));
  // A file that is broken for a moment does not take the scene away.
  await write('#usda 1.0', '#usda 1.0\n(((');
  await t.click('Reload from disk', '.top');
  await t.until(() => /could not be read again/.test(document.querySelector('.banner')?.textContent));
  await t.about('Selected prim, in scene.usda', 'Ball');
  await write('#usda 1.0\n(((', '#usda 1.0');
  await t.click('Reload from disk', '.top');
  await t.until(() => !document.querySelector('.banner'));
  // Unsaved changes would be lost.
  await t.type('primvars:displayColor:', '[(1, 1, 1)]');
  await t.page.waitForSelector('.save');
  await t.ready();
  await t.click('Reload from disk', '.top');
  await t.until(() => /Reading the files again loses/.test(document.querySelector('.dialog')?.textContent));
  await t.click('Discard and reload', '.dialog');
  await t.until(() => !document.querySelector('.save'));
});
check('console and cameras', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  // All of the bar opens and closes it.
  const bar = await (await t.page.$('.console-bar')).boundingBox();
  for (const x of [20, bar.width / 2, bar.width - 10]) {
    await t.page.mouse.click(bar.x + x, bar.y + bar.height / 2);
    await t.page.waitForSelector('.console');
    await t.page.mouse.click(bar.x + x, bar.y + bar.height / 2);
    await t.until(() => !document.querySelector('.console'));
  }
  await t.click('Console', '.bottom nav');
  await t.until(() => /Opened/.test(document.querySelector('.console ol')?.textContent));
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  await t.type('radius', '0.6');
  await t.until(() => /Set radius on Ball to 0\.6, in scene\.usda/.test(document.querySelector('.console ol').textContent));
  await t.row('/World');
  await t.about('Selected prim', 'World');
  await t.click('/World/Ball', '.console');
  await t.about('Selected prim', 'Ball');
  // Frustums can be hidden.
  await t.page.keyboard.press('q');
  const shot = async () => (await (await t.page.$('.canvas')).screenshot()).toString('base64');
  const shown = await shot();
  await t.click('Camera frustums', '.top', 'label');
  assert.ok(await shot() !== shown);
  await t.click('Camera frustums', '.top', 'label');
  assert.ok(await shot() === shown);
});
check('running Python, and the history', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  // The last message is in the bar as long as the console is closed.
  assert.match((await t.text('.bottom .last')).join(), /Opened .*scene\.usda/);
  // The key above Tab opens the console, ready to type. The same button closes it.
  await t.page.keyboard.press('Backquote');
  await t.until(() => document.activeElement?.matches('.prompt textarea'));
  assert.deepEqual(await t.text('.bottom .last'), []);
  const typeIn = async (code) => {
    await t.page.focus('.prompt textarea');
    await t.page.keyboard.type(code);
  };
  const run = async (code) => {
    await typeIn(code);
    await t.page.keyboard.press('Enter');
    await t.ready();
  };
  const says = (what) => t.page.waitForFunction((what) => document.querySelector('.console ol').textContent.includes(what), { timeout: 20000 }, what);
  const field = () => t.page.$eval('.prompt textarea', (e) => e.value);
  await run("tower = UsdGeom.Cube.Define(stage, '/World/Tower'); UsdGeom.XformCommonAPI(tower).SetTranslate((0, 3, 0)); select(tower)");
  await t.about('Selected prim', 'Tower');
  await run("prim.GetAttribute('xformOp:translate').Get()");
  await says('Gf.Vec3d(0.0, 3.0, 0.0)');
  // Blocks go on until an empty line. The next line is indented by itself.
  await typeIn('for name in "ab":');
  await t.page.keyboard.press('Enter');
  await t.page.keyboard.type('print("name is", name)');
  await t.page.keyboard.press('Enter');
  assert.equal(await field(), 'for name in "ab":\n    print("name is", name)\n    ');
  await t.page.keyboard.press('Enter');
  await says('name is b');
  // Tab completes, and lists what there is.
  await typeIn('stage.GetPrimAtP');
  await t.page.keyboard.press('Tab');
  await t.until(() => document.querySelector('.prompt textarea').value.startsWith('stage.GetPrimAtPath'));
  await t.page.keyboard.down('Control');
  await t.page.keyboard.press('a');
  await t.page.keyboard.up('Control');
  await typeIn('stage.GetPrimAtPath("/World/Cr');
  await t.page.keyboard.press('Tab');
  await t.until(() => document.querySelectorAll('.prompt .found li').length === 2);
  await t.page.keyboard.press('ArrowDown');
  await t.page.keyboard.press('Enter');
  assert.match(await field(), /"\/World\/CrateB/);
  await t.page.keyboard.down('Control');
  await t.page.keyboard.press('a');
  await t.page.keyboard.up('Control');
  await t.page.keyboard.press('Backspace');
  // What a script did before it failed can be taken back.
  await run("stage.RemovePrim('/World/Tower'); nonsense");
  await says("name 'nonsense' is not defined");
  await t.until(() => !document.querySelector('.row[title="/World/Tower"]'));
  await t.page.evaluate(() => document.activeElement.blur());
  await t.press('z');
  await t.page.waitForSelector('.row[title="/World/Tower"]');
  await t.ready();
  // Up brings the last ones back.
  await t.page.focus('.prompt textarea');
  await t.page.keyboard.press('ArrowUp');
  assert.match(await field(), /nonsense$/);
  await t.page.keyboard.press('ArrowDown');
  assert.equal(await field(), '');
  // Files, from the button or dropped on the page.
  const [chooser] = await Promise.all([t.page.waitForFileChooser(), t.click('Run file', '.console')]);
  const script = join(tmpdir(), 'webusd check.py');
  writeFileSync(script, 'import math\ndef main():\n    ball = UsdGeom.Sphere(stage.GetPrimAtPath("/World/Ball"))\n' +
    '    ball.GetRadiusAttr().Set(math.floor(2.5))\n\nif __name__ == "__main__":\n    main()\n    print("done with", __file__)\n');
  await chooser.accept([script]);
  await says('done with');
  await t.ready();
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  assert.equal(await t.value('radius'), '2');
  await t.page.evaluate(() => document.activeElement.blur());
  await t.press('z');
  await t.until(() => document.querySelector('.inspector [aria-label="radius"]').value === '0.3');
  await t.ready();

  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  await t.type('radius', '0.6');
  await t.ready();
  await t.click('History', '.bottom nav');
  const steps = () => t.page.$$eval('.history button', (all) => all.map((b) =>
    (b.classList.contains('undone') ? '-' : '') + (b.getAttribute('aria-current') ? '>' : '') + b.querySelector('.cut').textContent.slice(0, 10)));
  assert.deepEqual(await steps(), ['Opened sce', 'Run tower ', '>Set radius']);
  await t.click('Opened', '.history');
  await t.until(() => document.querySelectorAll('.history .undone').length === 2);
  await t.ready();
  assert.deepEqual(await steps(), ['>Opened sce', '-Run tower ', '-Set radius']);
  assert.ok(!(await t.text('.row-name')).includes('Tower'));
  await t.click('Run', '.history');
  await t.until(() => document.querySelectorAll('.history .undone').length === 1);
  await t.ready();
  assert.ok((await t.text('.row-name')).includes('Tower'));
  await t.click('History', '.bottom nav');
  assert.equal(await t.page.$('.drawer'), null);
});
check('dragging prims, materials and relationships', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  const middle = (selector) => t.page.$eval(selector, (e) => {
    const r = e.getBoundingClientRect();
    return [r.x + r.width / 2, r.y + r.height / 2];
  });
  const drag = async (path, to) => {
    const from = await middle(`.row[title="${path}"]`);
    await t.page.mouse.move(...from);
    await t.page.mouse.down();
    await t.page.mouse.move(from[0] + 8, from[1] + 8, { steps: 3 });
    const [x, y] = await middle(to);
    await t.page.mouse.move(x, y, { steps: 6 });
    await t.page.mouse.move(x + 3, y + 1, { steps: 3 });
    await t.page.mouse.up();
    await t.ready();
  };
  const picture = async () => (await (await t.page.$('.canvas')).screenshot()).toString('base64');
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  // By hand from the hierarchy, onto the field.
  const before = await picture();
  const bound = (path) => t.page.waitForSelector(`[aria-label="material:binding: ${path}"]`);
  await bound('not set');
  await t.click('', 'body', '.row[title="/World/Looks"] .fold');
  await t.page.waitForSelector('.row[title="/World/Looks/Floor"]');
  await drag('/World/Looks/Floor', '.targets .field');
  await bound('/World/Looks/Floor');
  await t.ready();
  assert.ok(await picture() !== before, 'the material shows');
  await t.press('z');
  await bound('not set');
  await t.ready();
  await drag('/World/Ball', '.row[title="/World/Lights"]');
  await t.page.waitForSelector('.row[title="/World/Lights/Ball"][aria-selected=true]');
  await t.press('z');
  await t.page.waitForSelector('.row[title="/World/Ball"][aria-selected=true]');
  await t.ready();
});
check('choosing a material', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  const picture = async () => (await (await t.page.$('.canvas')).screenshot()).toString('base64');
  await t.row('/World/Floor');
  await t.about('Selected prim', 'Floor');
  const field = '.line:has([data-name="material:binding"]) .field';
  const bound = async (path) => {
    await t.page.waitForSelector(`[aria-label="material:binding: ${path}"]`);
    await t.ready();
  };
  await bound('/World/Looks/Floor');
  const before = await picture();
  // A click on the name lists what there is to choose from, with nothing at all on top.
  await t.page.click(field);
  await t.until(() => document.querySelectorAll('.dialog .choices button').length > 3);
  const choices = await t.text('.dialog .choices button');
  assert.equal(choices[0], 'none');
  assert.ok(choices.includes('/World/Tentacle/Looks/Skin'));
  assert.equal(await t.page.$('.dialog [aria-label^="Take"]'), null);
  assert.deepEqual(await t.text('.dialog .choices [aria-pressed=true]'), ['/World/Looks/Floor']);
  await t.click('none', '.dialog');
  await bound('none');
  assert.equal(await t.page.$('.dialog'), null);
  assert.ok(await picture() !== before);
  // That is an opinion of its own, and without it the weaker one is back.
  await t.page.hover(field);
  await t.click('', '.line:has([data-name="material:binding"])', '[aria-label^="Remove"]');
  await bound('/World/Looks/Floor');
  await t.page.click(field);
  await t.until(() => document.querySelectorAll('.dialog .choices button').length > 3);
  await t.click('/World/Tentacle/Looks/Skin', '.dialog');
  await bound('/World/Tentacle/Looks/Skin');
  // The arrow goes there, and is right next to the one to remove it.
  const [go, trash] = await t.page.evaluate(() => {
    const line = document.querySelector('.line:has([data-name="material:binding"])');
    return ['.go', '[aria-label^="Remove"]'].map((s) => { const { left, right } = line.querySelector(s).getBoundingClientRect(); return { left, right }; });
  });
  assert.ok(trash.left - go.right >= 0 && trash.left - go.right <= 8, JSON.stringify([go, trash]));
  await t.page.click('.go');
  await t.about('Selected prim', 'Skin');
});
check('playback', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  await t.page.click('[aria-label="Play"]');
  await t.until(() => +document.querySelector('.now').value > 10);
  await t.page.click('[aria-label="Pause"]');
});
check('moving, rotating and scaling by hand', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  await t.page.keyboard.press('q');
  await t.row('/World/CrateB');
  await t.about('Selected prim', 'CrateB');
  await t.ready();
  await t.page.keyboard.press('f');
  // Without a tool, this looks around.
  await t.pull(20, 0);
  assert.equal(await t.page.$('.save'), null);
  // The handles of the ball are in its middle, those of a crate at its bottom.
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  await t.ready();
  await t.page.keyboard.press('f');
  const ball = async () => Number(await t.value('xformOp:translate 1'));
  const before = await ball();
  await t.page.keyboard.press('w');
  await t.pull(90, 0);
  assert.notEqual(await ball(), before);
  assert.match(await t.page.$eval('.toast', (e) => e.textContent), /replaces the animation from animation\.usda/);
  // The same move, but where the keys are.
  await t.click('Set a key there', '.toast');
  await t.until(() => document.querySelector('.tab:has(.pencil[aria-pressed=true])')?.textContent.trim() === 'animation.usda');
  await t.ready();
  await t.until((x) => Number(document.querySelector('.inspector [aria-label="xformOp:translate 1"]')?.value) !== x, before);
  assert.equal(await t.page.$('.toast'), null);
  await t.press('z');
  await t.until(() => !document.querySelector('.save'));
  await t.ready();
  assert.equal(await ball(), before);
  // Escape puts it back in the middle of a drag, and does not deselect.
  await t.pull(60, 20, { drop: false });
  await t.page.keyboard.press('Escape');
  await t.page.mouse.up();
  await t.ready();
  await t.until(() => !document.querySelector('.save'));
  await t.until((x) => Number(document.querySelector('.inspector [aria-label="xformOp:translate 1"]').value) === x, before);
  await t.about('Selected prim', 'Ball');
  // A new op comes with its first use. Ctrl makes steps.
  for (const [key, name] of [['r', 'xformOp:scale 1'], ['e', 'xformOp:rotateXYZ 2']]) {
    await t.page.keyboard.press(key);
    await t.pull(70, 0, { hold: key === 'r' ? 'Control' : null });
    await t.page.waitForSelector(`.inspector [aria-label="${name}"]`);
  }
  const scale = Number(await t.value('xformOp:scale 1'));
  assert.ok(scale !== 1 && Math.abs(scale * 10 - Math.round(scale * 10)) < 1e-6, String(scale));
  await t.press('z');
  await t.until(() => !document.querySelector('.inspector [aria-label^="xformOp:rotateXYZ"]'));
  await t.press('z');
  await t.until(() => !document.querySelector('.save'));
  // A plain click on the handles selects what is behind them.
  await t.page.keyboard.press('Escape');
  await t.about('Composed scene', 'scene.usda');
  await t.pull(0, 0);
  await t.about('Selected prim', 'Ball');
  await t.pull(0, 0);
  await t.about('Selected prim', 'Ball');
  assert.equal(await t.page.$('.save'), null);
  // What cannot be moved says why.
  await t.row('/World/Lights');
  await t.about('Selected prim', 'Lights');
  await t.page.waitForSelector('.tools.off');
  await t.page.keyboard.press('w');
  await t.until(() => /Scope has no position/.test(document.querySelector('.toast')?.textContent));
});
check('adding, renaming and deleting prims', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  const dialog = () => t.page.$eval('.dialog', (d) => ({ name: d.querySelector('[aria-label=Name]').value, parent: d.querySelector('select').value,
    layer: d.querySelector('.layer-chip').textContent, off: d.querySelector('.primary').disabled, error: d.querySelector('.error').textContent }));
  await t.page.click('[aria-label="Add a prim"]');
  await t.page.waitForSelector('.dialog');
  assert.deepEqual(await dialog(), { name: 'Prim', parent: '/World', layer: 'scene.usda', off: true, error: '' });
  // The name follows the type until there is one that the user typed.
  await t.click('Sphere light', '.dialog');
  await t.until(() => document.querySelector('.dialog [aria-label=Name]').value === 'SphereLight' && !document.querySelector('.dialog .primary').disabled);
  await t.page.$eval('.dialog [aria-label=Name]', (e) => { e.focus(); e.select(); });
  for (const [name, why] of [['Ball', /already is a Ball/], ['2 b', /no digit at the start/]]) {
    await t.press('a');
    await t.page.keyboard.type(name);
    const now = await dialog();
    assert.ok(now.off && why.test(now.error), JSON.stringify(now));
  }
  await t.click('Cancel', '.dialog');
  await t.page.click('[aria-label="Add a prim"]');
  await t.page.waitForSelector('.dialog');
  await t.click('Sphere light', '.dialog');
  await t.until(() => !document.querySelector('.dialog .primary').disabled);
  await t.click('Add', '.dialog .buttons');
  await t.about('Selected prim', 'SphereLight');
  await t.ready();
  await t.page.keyboard.press('F2');
  await t.page.waitForSelector('.rename');
  await t.page.keyboard.type('Lamp');
  await t.page.keyboard.press('Enter');
  await t.about('Selected prim', 'Lamp');
  await t.ready();
  // The selection follows, also when that is undone.
  await t.press('z');
  await t.about('Selected prim', 'SphereLight');
  await t.ready();
  await t.press('y');
  await t.about('Selected prim', 'Lamp');
  await t.ready();
  await t.page.keyboard.press('Delete');
  await t.about('Composed scene', 'scene.usda');
  await t.ready();
  assert.ok(!(await t.text('.row-name')).includes('Lamp'));
  // This one has to change its name in two layers.
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  await t.page.keyboard.press('F2');
  await t.page.waitForSelector('.rename');
  await t.page.keyboard.type('Sun');
  await t.page.keyboard.press('Enter');
  await t.about('Selected prim', 'Sun');
  assert.match(await t.page.$eval('.toast', (e) => e.textContent), /Renamed in .*animation\.usda/);
  await t.ready();
  // Names that USD does not take are refused, with the reason.
  await t.page.keyboard.press('F2');
  await t.page.waitForSelector('.rename');
  await t.page.keyboard.type('1 2');
  await t.page.keyboard.press('Enter');
  await t.until(() => /cannot be the name/.test(document.querySelector('.toast')?.textContent));
  // What comes through a reference cannot go, but can be switched off.
  await t.page.$eval('.row[title="/World/CrateB"] .fold', (e) => e.click());
  await t.row('/World/CrateB/Box');
  await t.about('Selected prim', 'Box');
  await t.page.keyboard.press('Delete');
  await t.until(() => /only be deleted in there/.test(document.querySelector('.toast')?.textContent));
  await t.click('Deactivate', '.toast');
  await t.page.waitForSelector('.row.inactive[title="/World/CrateB/Box"]');
  await t.ready();
  // In a layer, only that layer loses it.
  await t.layer('animation.usda', '.pencil');
  await t.ready();
  await t.layer('animation.usda');
  await t.row('/World/Sun');
  await t.about('Selected prim, in animation.usda', 'Sun');
  await t.page.keyboard.press('F2');
  await t.page.waitForSelector('.rename');
  await t.page.keyboard.type('Moon');
  await t.page.keyboard.press('Enter');
  await t.about('Selected prim, in animation.usda', 'Moon');
  await t.ready();
  await t.page.keyboard.press('Delete');
  await t.until(() => ![...document.querySelectorAll('.row-name')].some((r) => r.textContent === 'Moon'));
  await t.page.click('.tab.composed');
  await t.ready();
  await t.row('/World/Moon');
  await t.about('Selected prim', 'Moon');
});
check('references, up to the file on disk', async (t) => {
  await t.page.goto(URL_);
  await t.folders();
  await t.click('Open folder');
  await t.ready();
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  await t.section('References', 'Add');
  await t.until(() => document.querySelectorAll('.choices button').length === 8);
  // The prim itself is in there, so this must not work.
  await t.page.keyboard.type('scene.usda');
  await t.click('scene.usda', '.choices');
  await t.click('Add to', '.dialog');
  await t.until(() => /itself/.test(document.querySelector('.dialog .error')?.textContent));
  await t.page.$eval('.dialog input', (e) => { e.focus(); e.select(); });
  await t.page.keyboard.type('crate');
  await t.until(() => document.querySelectorAll('.choices button').length === 1);
  await t.page.click('.choices button');
  await t.click('Payload', '.dialog');
  await t.click('Add to', '.dialog');
  await t.until(() => !document.querySelector('.dialog'));
  await t.ready();
  await t.until(() => /crate\.usda/.test(document.querySelector('.reference')?.textContent));
  await t.page.waitForSelector('.row[title="/World/Ball"] .fold[aria-hidden=false], .row[title="/World/Ball"] [title="Has payloads"]');
  // Prims of the same scene can be followed as well.
  await t.row('/World/Floor');
  await t.about('Selected prim', 'Floor');
  await t.section('References', 'Add');
  await t.click('Inherit', '.dialog');
  await t.page.type('.dialog [aria-label="Target prim"]', 'ball');
  await t.until(() => document.querySelectorAll('.choices button').length === 1);
  await t.page.click('.choices button');
  await t.click('Add to', '.dialog');
  await t.until(() => /inherit/.test(document.querySelector('.line:has(.reference) .name')?.textContent));
  await t.ready();
  await t.press('s');
  await t.page.waitForSelector('.dialog');
  await t.click('Overwrite', '.dialog');
  await t.until(() => !document.querySelector('.save'));
  const saved = await t.file('scene.usda');
  assert.match(saved, /over "Ball" \(\s*prepend payload = @\.\/assets\/crate\.usda@/);
  assert.match(saved, /(over|def Mesh) "Floor" \([^)]*prepend inherits = <\/World\/Ball>/);
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  await t.page.click('.inspector [aria-label^="Remove this payload"]');
  await t.until(() => !document.querySelector('.reference'));
});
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
  await t.page.evaluate(() => { document.querySelector('.row').dataset.old = ''; });
  await t.click('Open file');
  await t.until(() => document.querySelector('.row:not([data-old])') && !document.querySelector('.row[data-old]'));
  await t.ready();
  assert.deepEqual(await t.text('.banner'), []);
  await t.page.reload();
  await t.page.waitForSelector('.recent');
  await t.click('scene.usda', '.welcome');
  await t.ready();
  assert.deepEqual(await t.text('.banner'), []);
});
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
});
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
  // Two changed layers come as one download.
  await t.page.evaluate(() => {
    HTMLAnchorElement.prototype.click = function () { (window.downloads ??= []).push(this.download); };
  });
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  await t.type('radius', '0.6');
  await t.page.waitForSelector('.save');
  await t.ready();
  await t.layer('layout.usda', '.pencil');
  await t.ready();
  await t.row('/World/Floor');
  await t.about('Selected prim', 'Floor');
  await t.click('Add', '.metadata');
  await t.click('comment', '.context');
  await t.until(() => /2 layers/.test(document.querySelector('.save')?.textContent));
  await t.press('s');
  await t.until(() => /doesn’t allow direct access to files on disk like Chrome or Edge/.test(document.querySelector('.dialog')?.textContent));
  assert.equal(await t.page.$eval('.dialog', (d) => d.scrollWidth > d.clientWidth), false);
  await t.click('Download', '.dialog');
  await t.until(() => window.downloads?.join() === 'scene-changed-layers.zip');
  await t.until(() => !document.querySelector('.save'));
});
check('saving a binary file to disk that is still being read', async (t) => {
  // Large values stay in the file until they are needed, also while it is written.
  const usd = await load();
  const file = '/sample/big.usd', count = 60_000;
  usd.FS.mkdirTree('/sample');
  const read = (data) => {
    usd.closeStage();
    usd.FS.writeFile(file, data);
    assert.ok(JSON.parse(usd.openStage(file)).ok);
  };
  const points = (name) => {
    const { id } = JSON.parse(usd.buildScene(1)).items.find((i) => i.path === `/${name}`);
    return Buffer.from(usd.geometry(id).position.buffer).toString('base64');
  };
  read(readFileSync(new URL('data/binary.usd', import.meta.url)));
  const all = Array.from({ length: count }, (_, i) => `(${i}, ${i % 7}, 1)`).join(', ');
  for (const name of ['P', 'Q']) {
    assert.ok(JSON.parse(usd.addPrim('', '/', name, 'Points')).ok);
    assert.ok(JSON.parse(usd.setValue('', `/${name}`, 'points', `[${all}]`, NaN, 0)).ok);
  }
  const data = Buffer.from(usd.FS.readFile(usd.exportLayer(file, '')));
  await t.page.goto(URL_);
  await t.page.evaluate(async (bytes) => {
    const top = await navigator.storage.getDirectory();
    const dir = await top.getDirectoryHandle('Binary', { create: true });
    window.big = await dir.getFileHandle('big.usd', { create: true });
    const w = await window.big.createWritable();
    await w.write(Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0)));
    await w.close();
    window.showDirectoryPicker = async () => dir;
  }, data.toString('base64'));
  await t.click('Open folder');
  await t.ready();
  await t.row('/S');
  await t.about('Selected prim', 'S');
  for (const radius of ['2', '3']) {
    await t.type('radius', radius);
    await t.page.waitForSelector('.save');
    await t.ready();
    await t.press('s');
    await t.until(() => !document.querySelector('.save') || document.querySelector('.dialog'));
    if (await t.page.$('.dialog')) await t.click('Overwrite', '.dialog');
    await t.until(() => !document.querySelector('.save'));
    await t.ready();
  }
  const saved = await t.page.evaluate(async () => {
    const bytes = new Uint8Array(await (await window.big.getFile()).arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(text);
  });
  const before = points('P');
  assert.ok(before.length > count * 5);
  read(Buffer.from(saved, 'base64'));
  assert.equal(points('P'), before);
  assert.equal(points('Q'), before);
  assert.equal(usd.valueText('', '/S', 'radius', NaN), '"3"');
});
check('payloads, one by one', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  const menu = async (what) => {
    await (await t.page.$('.row[title="/World/Tentacle"]')).click({ button: 'right' });
    await t.click(what, '.context');
    await t.ready();
  };
  const picture = async () => (await (await t.page.$('.canvas')).screenshot()).toString('base64');
  await t.page.keyboard.press('q');
  const whole = await picture();
  await menu('Unload payloads');
  await t.page.waitForSelector('.row[title="/World/Tentacle"] .unloaded');
  assert.ok(await picture() !== whole);
  // It stays out while other things change.
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  await t.type('radius', '0.6');
  await t.page.waitForSelector('.save');
  await t.ready();
  assert.ok(await t.page.$('.row[title="/World/Tentacle"] .unloaded'));
  await t.press('z');
  await t.until(() => !document.querySelector('.save'));
  await t.page.keyboard.press('Escape');
  await t.about('Composed scene', 'scene.usda');
  await menu('Load payloads');
  await t.until(() => !document.querySelector('.row[title="/World/Tentacle"] .unloaded'));
  await t.page.keyboard.press('Escape');
  await t.about('Composed scene', 'scene.usda');
  assert.ok(await picture() === whole);
  // The same with the tag in the hierarchy, and the button next to the references.
  await t.page.click('.row[title="/World/Tentacle"] .load');
  await t.page.waitForSelector('.row[title="/World/Tentacle"] .unloaded');
  await t.ready();
  await t.row('/World/Tentacle');
  await t.about('Selected prim', 'Tentacle');
  await t.click('load payload', '.inspector');
  await t.until(() => !document.querySelector('.row[title="/World/Tentacle"] .unloaded'));
  await t.ready();
  await t.click('unload payload', '.inspector');
  await t.page.waitForSelector('.row[title="/World/Tentacle"] .unloaded');
  await t.click('Load all payloads', '.top');
  await t.until(() => !document.querySelector('.row[title="/World/Tentacle"] .unloaded'));
});
check('options for opening a scene', async (t) => {
  await t.page.goto(URL_);
  await t.click('Load payloads when opening', '.top', 'label');
  await t.click('Sample scene');
  await t.ready();
  await t.page.waitForSelector('.row[title="/World/Tentacle"] .unloaded');
  assert.match((await t.text('.bottom .last')).join(), /1 payload is not loaded/);
  await t.click('Load all payloads', '.top');
  await t.until(() => !document.querySelector('.unloaded'));
  await t.ready();
  // Between two keys, a value changes evenly or not at all.
  const at = async (time) => {
    await t.page.$eval('.now', (e, time) => { e.value = time; e.dispatchEvent(new Event('change', { bubbles: true })); }, time);
    await t.ready();
    await new Promise((r) => setTimeout(r, 100));
    return t.page.$$eval('.line:has([data-name^="xformOp:translate"]) input', (all) => all.map((e) => e.value).join());
  };
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  const key = await at(1), between = await at(1.9);
  assert.notEqual(between, key);
  await t.click('Interpolate between keys', '.top', 'label');
  await t.ready();
  assert.equal(await at(1.9), key);
  // Both are remembered.
  await t.page.goto(URL_);
  assert.deepEqual(await t.page.$$eval('.top label', (all) => all.filter((l) => /payloads when|Interpolate/.test(l.textContent))
    .map((l) => l.querySelector('input').checked)), [false, false]);
});
check('editing a layer as text', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  const { page } = t;
  const mode = (name) => t.click(name, '.switch');
  // The whole scene has no text.
  assert.equal(await page.$eval('.switch button:last-child', (b) => b.disabled), true);
  await t.layer('scene.usda');
  await t.until(() => !document.querySelector('.switch button:last-child').disabled);
  await mode('Text');
  await page.waitForSelector('.cm-line');
  // It is below the buttons, and there is no timeline.
  const [top, bottom, over] = await page.evaluate(() => {
    const line = document.querySelector('.timeline').getBoundingClientRect();
    return [document.querySelector('.cm-editor').getBoundingClientRect().top, document.querySelector('.switch').getBoundingClientRect().bottom,
      !!document.elementFromPoint(line.x + 40, line.y + 20).closest('.layer-text')];
  });
  assert.ok(top >= bottom, `${top} ${bottom}`);
  assert.ok(over);
  const add = async (text) => {
    await page.focus('.cm-content');
    await page.keyboard.down('Control');
    await page.keyboard.press('End');
    await page.keyboard.up('Control');
    await page.keyboard.type(text);
  };
  // Nothing happens until it is applied, but it counts as a change.
  assert.equal(await page.$('.apply'), null);
  await add('def Cube "Typed" {}');
  await page.waitForSelector('.apply');
  await page.waitForSelector('.save');
  assert.equal(await page.$('.row[title="/Typed"]'), null);
  // It is still there after looking at something else.
  await t.layer('layout.usda');
  await t.until(() => /layout/.test(document.querySelector('.inspector h1').textContent) && !document.querySelector('.apply'));
  await t.layer('scene.usda');
  await page.waitForSelector('.apply');
  await mode('3D');
  await t.until(() => !document.querySelector('.layer-text'));
  await page.waitForSelector('.save');
  await mode('Text');
  // What is typed after that belongs to the same change.
  await t.until(() => /Typed/.test(document.querySelector('.cm-content')?.textContent));
  await add('\ndef Sphere "Later" {}');
  await t.press('Enter');
  await page.waitForSelector('.row[title="/Typed"]');
  await page.waitForSelector('.row[title="/Later"]');
  await t.until(() => !document.querySelector('.apply'));
  assert.match((await t.text('.bottom .last')).join(), /Edit the text of scene\.usda/);
  await t.click('Undo', '.top');
  await t.until(() => !document.querySelector('.row[title="/Typed"]') && !document.querySelector('.save'));
  await t.ready();
  await t.until(() => !/Typed/.test(document.querySelector('.cm-content').textContent));
  // Mistakes are pointed out, and change nothing.
  await add('def def "Typed" {}');
  await t.press('Enter');
  await t.until(() => /^Line \d+: /.test(document.querySelector('.text-error')?.textContent));
  assert.equal(await page.$('.row[title="/Typed"]'), null);
  await t.click('Discard', '.overlay');
  await t.until(() => !document.querySelector('.apply, .text-error, .save'));
  assert.doesNotMatch((await t.text('.cm-content')).join(), /Typed/);
  // Edits from elsewhere show up in the text.
  await page.keyboard.press('Escape');
  await t.row('/World');
  await t.about('Selected prim, in scene.usda', 'World');
  await t.menu('.row[title="/World"]');
  await t.click('Deactivate', '.context');
  await t.until(() => /active = false/.test(document.querySelector('.cm-content').textContent));
});
check('saving the text of a layer to disk', async (t) => {
  await t.page.goto(URL_);
  await t.folders();
  await t.click('Open folder');
  await t.ready();
  await t.layer('scene.usda');
  await t.until(() => !document.querySelector('.switch button:last-child').disabled);
  await t.click('Text', '.switch');
  await t.page.waitForSelector('.cm-line');
  await t.page.focus('.cm-content');
  await t.press('End');
  await t.page.keyboard.type('def Cube "Typed" {}');
  await t.page.waitForSelector('.save');
  // Saving applies it first.
  await t.press('s');
  await t.until(() => /USD files on disk/.test(document.querySelector('.dialog')?.textContent));
  assert.deepEqual(await t.text('.save-list li'), ['scene.usda']);
  await t.click('Overwrite', '.dialog');
  await t.until(() => !document.querySelector('.save') && !document.querySelector('.apply'));
  assert.match(await t.file('scene.usda'), /def Cube "Typed"/);
  // What cannot be read is not saved, and not dropped without asking either.
  await t.page.focus('.cm-content');
  await t.press('End');
  await t.page.keyboard.type('oops');
  await t.press('s');
  await t.page.waitForSelector('.text-error');
  assert.equal(await t.page.$('.dialog'), null);
  assert.doesNotMatch(await t.file('scene.usda'), /oops/);
  await t.click('Open the sample scene', '.top');
  await t.until(() => /Discard/.test(document.querySelector('.dialog')?.textContent));
});
check('explanations of names', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  const tip = async (selector, says) => {
    await t.page.mouse.move(700, 1);
    await t.until(() => !document.querySelector('.tip'));
    await t.page.hover(selector);
    await t.page.waitForSelector('.tip');
    assert.match((await t.text('.tip')).join(), says);
  };
  await tip('[data-name="metersPerUnit"]', /How long one unit is/);
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  await tip('[data-name="radius"]', /radius of the sphere/);
  await tip('[data-name="material:binding"]', /The material that/);
  await t.page.mouse.down();
  await t.until(() => !document.querySelector('.tip'));
  await t.page.mouse.up();
});
check('a package, by upload', async (t) => {
  await t.page.evaluateOnNewDocument(() => { delete window.showOpenFilePicker; });
  await t.page.goto(URL_);
  const [chooser] = await Promise.all([t.page.waitForFileChooser(), t.click('Open file')]);
  await chooser.accept([fileURLToPath(new URL('data/package.usdz', import.meta.url))]);
  await t.ready();
  await t.until(() => /package\.usdz/.test(document.querySelector('.title')?.textContent));
  assert.ok((await t.text('.row')).length > 0);
});
check('nothing moves by itself', async (t) => {
  await t.page.evaluateOnNewDocument(() => {
    window.moved = [];
    const about = (n) => n?.closest ? `${n.tagName}.${n.className}` : String(n?.nodeName);
    // Also the browser's own notion of it. Firefox has none.
    if (PerformanceObserver.supportedEntryTypes.includes('layout-shift')) new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (!e.hadRecentInput) window.moved.push(...e.sources.map((s) => about(s.node)));
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await t.page.goto(URL_);
  const places = () => t.page.evaluate(() => ['.rail', '.tree-panel', '.inspector', '.canvas', '.timeline', '.bottom', '.console-bar', '.line-out']
    .map((s) => { const b = document.querySelector(s).getBoundingClientRect(); return [s, b.x, b.y, b.width, b.height].join(' '); }));
  const before = await places();
  // Nothing at all is in there before there is a scene.
  assert.deepEqual(await t.page.evaluate(() => ['.rail', '.tree-panel', '.inspector', '.timeline', '.line-out']
    .map((s) => document.querySelector(s)).map((e) => e.textContent + e.querySelectorAll('input, button').length)), Array(5).fill('0'));
  await t.page.evaluate(() => {
    window.sizes = new Set();
    const look = () => { const { width, height } = document.querySelector('.canvas').getBoundingClientRect(); window.sizes.add(`${width} ${height}`); requestAnimationFrame(look); };
    look();
  });
  await t.click('Sample scene');
  // At once, before there is anything to put in there.
  await t.until(() => document.querySelector('.opening') || document.querySelector('.app.ready'));
  assert.deepEqual(await places(), before);
  await t.ready();
  assert.deepEqual(await places(), before);
  // The name in the title is centered, so it does start somewhere else.
  assert.deepEqual((await t.page.evaluate(() => window.moved)).filter((m) => m !== 'P.title'), []);
  // A growing count of problems does not push the last line away.
  assert.equal(await t.page.evaluate(() => {
    const left = () => document.querySelector('.line-out').getBoundingClientRect().left;
    const before = left();
    document.querySelector('.counts').innerHTML = '<span class="count">99+</span>';
    return left() - before;
  }), 0);
  for (const prim of ['/World/Ball', '/World/Floor', '/World/CrateA']) {
    // All sections come at once.
    await t.page.evaluate(() => {
      window.titles = [];
      const watch = () => {
        const now = document.querySelector('.inspector h1')?.textContent + ': ' + [...document.querySelectorAll('.section > summary')].map((s) => s.textContent.match(/[A-Za-z ]+/)[0]);
        if (window.titles.at(-1) !== now) window.titles.push(now);
      };
      window.watcher?.disconnect();
      (window.watcher = new MutationObserver(watch)).observe(document.querySelector('.inspector').parentElement, { childList: true, subtree: true });
    });
    await t.row(prim);
    await t.about('Selected prim', prim.split('/').at(-1));
    await new Promise((r) => setTimeout(r, 300));
    const titles = await t.page.evaluate(() => window.titles);
    assert.equal(titles.length, 1, titles.join('\n'));
    assert.match(titles[0], /Properties,References,/);
  }
  assert.deepEqual(await places(), before);
  assert.equal(await t.page.evaluate(() => window.sizes.size), 1);
});
check('scrollbars have a place of their own', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  await t.page.setViewport({ width: 1400, height: 420 });
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  const room = () => t.page.$eval('.inspector .scroll > div', (e) => [e.clientWidth, e.scrollHeight > e.clientHeight]);
  const [narrow, scrolls] = await room();
  await t.page.setViewport({ width: 1400, height: 1400 });
  const [wide, stillScrolls] = await room();
  assert.deepEqual([scrolls, stillScrolls], [true, false]);
  assert.equal(narrow, wide);
  // The rows go on below the bar, but what is in them ends before it.
  await t.page.setViewport({ width: 1400, height: 420 });
  await t.until(() => document.querySelector('.inspector .scrollbar').offsetHeight);
  const [panel, row, field, bar] = await t.page.evaluate(() => {
    const at = (s) => document.querySelector(s).getBoundingClientRect();
    return [at('.inspector'), at('.inspector .prop'), at('.inspector .prop .field'), at('.inspector .scrollbar')].map((r) => [r.left, r.right, r.width]);
  });
  assert.ok(Math.abs(panel[1] - row[1]) <= 1 && Math.abs(panel[0] - row[0]) <= 1, `${panel} ${row}`);
  assert.ok(bar[2] > 0 && field[1] <= bar[0], `${field} ${bar}`);
  // The bar can be dragged.
  const from = await t.page.$eval('.inspector .scrollbar', (b) => { const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
  await t.page.mouse.move(...from);
  await t.page.mouse.down();
  await t.page.mouse.move(from[0], from[1] + 60, { steps: 4 });
  await t.page.mouse.up();
  assert.ok(await t.page.evaluate(() => [...document.querySelectorAll('.inspector *')].some((e) => e.scrollTop > 20)));
});
check('menus of layers and properties', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  const layer = async (name, command) => {
    const at = await t.page.evaluateHandle((name) => [...document.querySelectorAll('.rail .tab')].find((x) => x.textContent.trim() === name), name);
    await at.click({ button: 'right' });
    await t.page.waitForSelector('.context');
    await t.click(command, '.context');
    await t.ready();
  };
  await layer('layout.usda', 'Send edits here');
  assert.equal(await t.target(), 'layout.usda');
  await layer('lighting.usda', 'Mute');
  await t.until(() => document.querySelector('.tab.muted')?.textContent.includes('lighting.usda'));
  await layer('lighting.usda', 'Unmute');
  await t.until(() => !document.querySelector('.tab.muted'));
  await layer('scene.usda', 'Collapse all below');
  assert.ok(!(await t.text('.tab')).includes('layout.usda'));
  assert.ok((await t.text('.tab')).includes('tentacle_geo.usda'));
  await layer('scene.usda', 'Collapse all layers');
  assert.ok(!(await t.text('.tab')).includes('tentacle_geo.usda'));
  await layer('scene.usda', 'Expand all layers');
  assert.ok((await t.text('.tab')).includes('layout.usda'));
  await layer('scene.usda', 'Send edits here');
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  await t.menu('.prop .name[data-name^="primvars:displayColor"]');
  assert.deepEqual(await t.text('.context button'), ['Show details', 'Show the layer that sets it', 'Copy name', 'Copy path', 'Copy value',
    'Add metadata…', 'Send opinion to layer…', 'Remove']);
  // A weaker layer has a value for it as well.
  await t.click('Remove', '.context');
  await t.until(() => /^Remove primvars:displayColor from scene/.test(document.querySelector('.last')?.textContent));
  await t.ready();
  await t.menu('.inspector header h1');
  await t.click('Show properties', '.context');
  await t.until(() => /hide \d+ defaults/.test(document.querySelector('.aside').textContent));
  await t.click('hide', '.inspector');
  await t.until(() => /show \d+ defaults/.test(document.querySelector('.aside').textContent));
  // That did not fold the section.
  assert.ok(await t.page.$('.section[open] .prop'));
});
check('new properties, metadata and types', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  const fill = async (label, text) => {
    await t.page.$eval(`.dialog [aria-label="${label}"]`, (e) => { e.focus(); e.select(); });
    await t.page.keyboard.type(text);
  };
  await t.section('Properties', 'Add');
  await t.page.waitForSelector('.dialog [aria-label="Name"]');
  await fill('Name', 'weight');
  assert.equal(await t.page.$('.dialog [aria-label="Type"]'), null);
  await t.click('Other', '.dialog');
  await fill('Type', 'number');
  await t.page.keyboard.press('Enter');
  await t.until(() => /no type called number/.test(document.querySelector('.dialog .error').textContent));
  await t.click('color3f', '.dialog');
  await fill('Value', '(1, 0, 0)');
  await t.page.keyboard.press('Enter');
  await t.until(() => !document.querySelector('.dialog') && document.querySelector('.prop .name[data-name="weight"]'));
  // Metadata of the property that was just made.
  await t.menu('.prop .name[data-name="weight"]');
  await t.click('Add metadata', '.context');
  await t.page.waitForSelector('.dialog [aria-label="Name"]');
  await fill('Name', 'unit');
  await fill('Value', 'kg');
  await t.page.keyboard.press('Enter');
  await t.until(() => !document.querySelector('.dialog'));
  await t.ready();
  await t.page.click('.prop .name[data-name="weight"]');
  await t.until(() => /kg/.test(document.querySelector('.details .line:has([data-name="customData:unit"])')?.textContent));
  await t.type('customData:unit', 'lb');
  await t.until(() => /lb/.test(document.querySelector('.details .line:has([data-name="customData:unit"])')?.textContent));
  // On the prim, in a group of its own, which opens and closes.
  await t.section('Metadata', 'Add');
  await t.click('Custom', '.context');
  await t.page.waitForSelector('.dialog [aria-label="Name"]');
  await fill('Name', 'studio:size');
  await t.click('Other', '.dialog');
  await fill('Type', 'double3');
  await fill('Value', '(1, 2, 3)');
  await t.page.keyboard.press('Enter');
  await t.page.waitForSelector('[data-name="customData:studio:size"]');
  await t.ready();
  const names = () => t.page.$$eval('.line [data-name^="customData"]', (all) => all.filter((e) => !e.closest('.details')).map((e) => e.dataset.name));
  assert.deepEqual(await names(), ['customData', 'customData:studio', 'customData:studio:size']);
  // Another one right into that group.
  await t.click('', '.line:has([data-name="customData:studio"])', '[aria-label^="Add"]');
  await t.page.waitForSelector('.dialog [aria-label="Name"]');
  await fill('Name', 'tag');
  await fill('Value', 'hero');
  await t.page.keyboard.press('Enter');
  await t.page.waitForSelector('[data-name="customData:studio:tag"]');
  await t.ready();
  await t.click('', '.line:has([data-name="customData:studio"])', '.fold-dict');
  assert.deepEqual(await names(), ['customData', 'customData:studio']);
  // A prim of a type that USD has no buttons for, and of one that it has never heard of.
  for (const type of ['PhysicsScene', 'StudioThing']) {
    await t.click('', 'body', '[aria-label="Add a prim"]');
    await t.page.waitForSelector('.dialog');
    await fill('Custom type', type);
    await t.page.keyboard.press('Enter');
    await t.about('Selected prim', type);
    await t.ready();
    await t.page.keyboard.press('Escape');
    await t.row('/World');
  }
  await t.layer('scene.usda');
  await t.about('Selected prim, in scene.usda', 'World');
  await t.click('Text', '.overlay');
  await t.until(() => /def StudioThing/.test(document.querySelector('.layer-text')?.textContent));
  const text = (await t.text('.cm-line')).join('\n');
  assert.match(text, /custom color3f weight = \(1, 0, 0\) \(\s+customData = \{\s+string unit = "lb"/);
  assert.match(text, /dictionary studio = \{\s+double3 size = \(1, 2, 3\)\s+string tag = "hero"/);
});
/** Pastes a text from another program. */
const pasteText = (t, text) => t.page.evaluate((text) => {
  // Firefox does not let a page put text into a real one.
  document.body.dispatchEvent(Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData: { getData: () => text } }));
}, text);
check('copying, cutting and pasting prims', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  const names = () => t.text('.row-name');
  await t.row('/World/CrateB');
  await t.about('Selected prim', 'CrateB');
  await t.press('c');
  // Next to the original, and the second one next to the first.
  for (const name of ['CrateB1', 'CrateB2']) {
    await t.press('v');
    await t.about('Selected prim', name);
    await t.ready();
    await t.page.waitForSelector(`.row[title="/World/${name}"]`);
  }
  await t.press('d');
  await t.about('Selected prim', 'CrateB3');
  await t.ready();
  await t.press('x');
  await t.until(() => !document.querySelector('.row[title="/World/CrateB3"]'));
  await t.ready();
  // Into something that is made to hold others.
  await t.menu('.row[title="/World/Lights"]');
  assert.match(await t.page.$$eval('.context button', (all) => all.find((b) => b.textContent.startsWith('Paste')).title), /into Lights/);
  await t.click('Paste', '.context');
  await t.about('Selected prim', 'CrateB3');
  await t.page.waitForSelector('.row[title="/World/Lights/CrateB3"][aria-selected=true]');
  await t.ready();
  assert.ok((await names()).includes('CrateB2'));
  // The text of a layer from somewhere else.
  await t.row('/World/Lights');
  await pasteText(t, '#usda 1.0\ndef Xform "Found"\n{\n    def Cube "Inside"\n    {\n    }\n}\n');
  await t.page.waitForSelector('.row[title="/World/Lights/Found"][aria-selected=true]');
  await t.ready();
  // Fields keep the keys to themselves.
  await t.page.focus('.search input');
  await t.press('d');
  await t.page.$eval('.search input', (e) => e.blur());
  // Hiding it changes the picture, and back.
  await t.row('/World/CrateB1');
  await t.about('Selected prim', 'CrateB1');
  const tags = () => t.text('.inspector .sub .tag');
  await t.page.keyboard.press('h');
  await t.until(() => [...document.querySelectorAll('.inspector .sub .tag')].some((x) => x.textContent === 'hidden'));
  await t.ready();
  await t.page.keyboard.press('h');
  await t.until(() => ![...document.querySelectorAll('.inspector .sub .tag')].some((x) => x.textContent === 'hidden'));
  assert.ok((await tags()).includes('component'));
});
check('adding, moving and removing layers, up to the disk', async (t) => {
  await t.page.goto(URL_);
  await t.folders();
  await t.click('Open folder');
  await t.ready();
  const tabs = () => t.text('.rail .tab-name');
  await t.page.click('[aria-label="Add a layer"]');
  await t.page.waitForSelector('.dialog');
  await t.page.$eval('.dialog [aria-label=Name]', (e) => { e.focus(); e.select(); });
  await t.page.keyboard.type('layers/layout.usda');
  await t.page.keyboard.press('Enter');
  await t.until(() => /already is a file/.test(document.querySelector('.dialog .error').textContent));
  await t.page.$eval('.dialog [aria-label=Name]', (e) => { e.focus(); e.select(); });
  await t.page.keyboard.type('fixes/shot');
  await t.page.keyboard.press('Enter');
  await t.until(() => !document.querySelector('.dialog'));
  await t.ready();
  assert.equal(await t.target(), 'shot.usda');
  assert.deepEqual((await tabs()).slice(0, 7), ['Composed scene', 'Session layer', 'scene.usda', 'shot.usda', 'lighting.usda', 'animation.usda', 'layout.usda']);
  await t.row('/World/Ball');
  await t.type('radius', '0.5');
  await t.ready();
  // By hand below another one, which makes it weaker.
  const tab = (name) => t.page.evaluateHandle((name) => [...document.querySelectorAll('.rail .tab')].find((x) => x.textContent.trim() === name), name);
  const drag = async (name, to, part) => {
    const a = await (await tab(name)).boundingBox(), b = await (await tab(to)).boundingBox();
    await t.page.mouse.move(a.x + 40, a.y + 15);
    await t.page.mouse.down();
    await t.page.mouse.move(a.x + 46, a.y + 18, { steps: 3 });
    await t.page.mouse.move(b.x + 40, b.y + b.height * part, { steps: 6 });
    await t.page.mouse.move(b.x + 42, b.y + b.height * part, { steps: 2 });
    await t.page.mouse.up();
    await t.ready();
  };
  await drag('lighting.usda', 'layout.usda', 0.9);
  assert.deepEqual((await tabs()).slice(3, 7), ['shot.usda', 'animation.usda', 'layout.usda', 'lighting.usda']);
  await drag('lighting.usda', 'animation.usda', 0.5);
  assert.deepEqual((await tabs()).slice(3, 7), ['shot.usda', 'animation.usda', 'lighting.usda', 'layout.usda']);
  await t.press('z');
  await t.ready();
  assert.deepEqual((await tabs()).slice(3, 7), ['shot.usda', 'animation.usda', 'layout.usda', 'lighting.usda']);
  const menu = async (name, command) => {
    await (await tab(name)).click({ button: 'right' });
    await t.page.waitForSelector('.context');
    await t.click(command, '.context');
  };
  await menu('layout.usda', 'Remove');
  await t.until(() => ![...document.querySelectorAll('.rail .tab-name')].some((x) => x.textContent === 'layout.usda'));
  await t.ready();
  await menu('scene.usda', 'Add sublayer');
  await t.click('From a file', '.dialog');
  await t.page.type('.dialog [aria-label="File"]', 'layout');
  await t.until(() => document.querySelectorAll('.choices button').length === 1);
  await t.page.click('.choices button');
  await t.click('Add', '.dialog .buttons');
  await t.until(() => !document.querySelector('.dialog'));
  await t.ready();
  assert.deepEqual((await tabs()).slice(3, 7), ['layout.usda', 'shot.usda', 'animation.usda', 'lighting.usda']);
  await menu('animation.usda', 'Offset and scale');
  await t.page.waitForSelector('.dialog [aria-label=Offset]');
  await t.page.$eval('.dialog [aria-label=Offset]', (e) => { e.focus(); e.select(); });
  await t.page.keyboard.type('10');
  await t.page.keyboard.press('Enter');
  await t.until(() => [...document.querySelectorAll('.rail .tab')].some((x) => /^animation\.usdatime/.test(x.textContent.trim())));
  await t.ready();
  await t.press('s');
  await t.page.waitForSelector('.dialog');
  assert.ok((await t.text('.save-list li')).some((l) => /shot\.usda.*A new file/.test(l)));
  await t.click('Overwrite', '.dialog');
  await t.until(() => !document.querySelector('.save'));
  assert.match(await t.file('fixes', 'shot.usda'), /over "Ball"[\s\S]*radius = 0\.5/);
  assert.match(await t.file('scene.usda'), /subLayers = \[\s*@\.\/layers\/layout\.usda@,\s*@\.\/fixes\/shot\.usda@,\s*@\.\/layers\/animation\.usda@ \(offset = 10\)/);
  await t.type('radius', '0.6');
  await t.page.waitForSelector('.save');
  await t.ready();
  await t.press('s');
  await t.until(() => !document.querySelector('.save'));
  assert.match(await t.file('fixes', 'shot.usda'), /radius = 0\.6/);
});
check('schemas and variants', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  await t.section('Metadata', 'Add');
  await t.click('apiSchemas', '.context');
  await t.until(() => document.querySelectorAll('.schemas .choices button').length > 20);
  const applied = () => t.text('.applied .value');
  await t.page.type('.dialog [aria-label=Schema]', 'collectionapi');
  await t.until(() => document.querySelectorAll('.schemas .choices button').length === 1);
  await t.page.click('.schemas .choices button');
  assert.ok(await t.page.$eval('.dialog .primary', (b) => b.disabled));
  await t.page.keyboard.type('lights');
  await t.page.keyboard.press('Enter');
  await t.until(() => document.querySelectorAll('.applied .value').length === 1);
  // One that USD has never heard of.
  await t.page.keyboard.type('StudioAPI');
  await t.page.keyboard.press('Enter');
  await t.until(() => document.querySelectorAll('.applied .value').length === 2);
  assert.deepEqual(await applied(), ['CollectionAPI:lights', 'StudioAPI']);
  await t.page.click('[aria-label="Remove StudioAPI"]');
  await t.until(() => document.querySelectorAll('.applied .value').length === 1);
  await t.click('Close', '.dialog');
  await t.ready();
  await t.page.waitForSelector('[aria-label="Edit the applied schemas"]');
  await t.section('Variants', 'Add');
  await t.page.type('.dialog [aria-label="Variant set"]', 'size');
  await t.page.type('.dialog [aria-label="Name"]', 'big');
  await t.page.keyboard.press('Enter');
  await t.page.waitForSelector('[aria-label="Variant size"]');
  await t.ready();
  // What is changed now goes into the variant, and with another one it is gone.
  await t.page.click('.pencil-in');
  await t.page.waitForSelector('.pencil-in[aria-pressed=true]');
  await t.section('Properties', 'Add');
  await t.page.type('.dialog [aria-label="Name"]', 'weight');
  await t.page.type('.dialog [aria-label="Value"]', '7');
  await t.page.keyboard.press('Enter');
  await t.page.waitForSelector('.prop .name[data-name="weight"]');
  await t.ready();
  await t.page.select('[aria-label="Variant size"]', '');
  await t.until(() => !document.querySelector('.prop .name[data-name="weight"]'));
  await t.ready();
  await t.page.select('[aria-label="Variant size"]', 'big');
  await t.page.waitForSelector('.prop .name[data-name="weight"]');
});
check('purposes and render contexts of materials', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  const surface = (color) => `token outputs:surface.connect = </Look/${color}/S.outputs:surface>
      def Shader "S" { uniform token info:id = "UsdPreviewSurface"\n color3f inputs:emissiveColor = ${{ Red: '(1, 0, 0)', Green: '(0, 1, 0)' }[color]}\n color3f inputs:diffuseColor = (0, 0, 0)\n token outputs:surface\n }`;
  await pasteText(t, `#usda 1.0
def Xform "Look" {
  def Material "Red" { ${surface('Red')}
      token outputs:mtlx:surface.connect = </Look/Red/M.outputs:out>
      def Shader "M" { uniform token info:id = "ND_standard_surface_surfaceshader"\n color3f inputs:emission_color = (0, 0, 1)\n float inputs:emission = 1\n color3f inputs:base_color = (0, 0, 0)\n token outputs:out\n }
  }
  def Material "Green" { ${surface('Green')}
  }
  def Sphere "Ball" ( prepend apiSchemas = ["MaterialBindingAPI"] ) {
    double radius = 1
    rel material:binding = </Look/Red>
    rel material:binding:full = </Look/Green>
  }
}
`);
  await t.page.waitForSelector('.row[title="/World/Look"]');
  await t.ready();
  await t.page.$eval('.row[title="/World/Look"] .fold', (e) => e.click());
  await t.row('/World/Look/Ball');
  await t.about('Selected prim', 'Ball');
  await t.page.keyboard.press('q');
  await t.page.keyboard.press('f');
  await new Promise((r) => setTimeout(r, 500));
  /** The colour in the middle of the view. */
  const color = async () => {
    const box = await (await t.page.$('.canvas')).boundingBox();
    const shot = await t.page.screenshot({ encoding: 'base64', clip: { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2), width: 2, height: 2 } });
    const [r, g, b] = await t.page.evaluate(async (data) => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const context = new OffscreenCanvas(2, 2).getContext('2d');
      context.drawImage(image, 0, 0);
      return [...context.getImageData(0, 0, 1, 1).data];
    }, shot);
    return r > g + 60 && r > b + 60 ? 'red' : g > r + 60 && g > b + 60 ? 'green' : b > r + 60 && b > g + 60 ? 'blue' : `${[r, g, b]}`;
  };
  const choose = async (menu, label) => {
    await t.click('View', '.menus');
    await t.click(menu, '.menus');
    await t.page.waitForSelector('.submenu .check');
    await t.click(label, '.submenu .menu-panel', '.check');
    await t.ready();
    await t.page.keyboard.press('Escape');
    await new Promise((r) => setTimeout(r, 200));
  };
  assert.equal(await color(), 'red');
  await choose('Material purpose', 'Full');
  assert.equal(await color(), 'green');
  await choose('Material purpose', 'Preview');
  await choose('Render context', 'mtlx');
  assert.equal(await color(), 'blue');
  await choose('Render context', 'Universal');
  assert.equal(await color(), 'red');
  // A binding just for one purpose.
  await t.page.click('.targets [aria-label="material:binding: /World/Look/Red"]');
  await t.page.waitForSelector('.dialog');
  await t.click('Preview', '.dialog');
  await t.page.type('.dialog [aria-label=Prim]', 'green');
  await t.until(() => document.querySelectorAll('.dialog .choices button').length === 2);
  await t.click('/World/Look/Green', '.dialog');
  await t.page.waitForSelector('.name[data-name="material:binding:preview"]');
  await t.ready();
  assert.equal(await color(), 'green');
});
check('statistics', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  await t.click('View', '.menus');
  await t.click('Stage statistics', '.menus');
  await t.page.waitForSelector('.statistics dl');
  const numbers = Object.fromEntries(await t.page.$$eval('.statistics dl > div', (all) => all.map((d) => [d.querySelector('dt').textContent, d.querySelector('dd').textContent])));
  assert.equal(numbers.Meshes, '3');
  assert.equal(numbers['Copies by point instancers'], '24');
  await t.page.click('.top-list button');
  await t.until(() => !document.querySelector('.dialog') && document.querySelector('.inspector .kind')?.textContent === 'Selected prim');
});
check('sections stay closed', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  const open = () => t.page.$$eval('.inspector .section', (all) => all.filter((s) => s.open).map((s) => s.querySelector('summary').firstChild.nextSibling.textContent));
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  assert.deepEqual(await open(), ['Variants', 'Properties', 'References', 'Metadata', 'Composed from']);
  await t.click('References', '.inspector', 'summary');
  await t.page.reload();
  await t.ready();
  await t.row('/World/CrateA');
  await t.about('Selected prim', 'CrateA');
  assert.deepEqual(await open(), ['Variants', 'Properties', 'Metadata', 'Composed from']);
});
check('a new scene, and exporting one', async (t) => {
  await t.page.goto(URL_);
  // Firefox asks for no place, and lets one download things.
  if (!firefox) await t.page.evaluate(() => {
    window.showSaveFilePicker = async ({ suggestedName }) => (await navigator.storage.getDirectory()).getFileHandle(suggestedName, { create: true });
  });
  await t.click('File', '.menus');
  await t.click('New scene', '.menus');
  await t.about('Composed scene', 'untitled.usda');
  await t.ready();
  await t.page.click('[aria-label="Add a prim"]');
  await t.page.waitForSelector('.dialog');
  await t.click('Cube', '.dialog');
  await t.click('Add', '.dialog .buttons');
  await t.page.waitForSelector('.row[title="/World/Cube"]');
  await t.ready();
  await t.click('Export flattened', '.menus');
  await t.until(() => /Exported the scene as untitled-flat\.usdc/.test(document.querySelector('.toast')?.textContent));
  if (!firefox) assert.equal(await t.page.evaluate(async () => (await (await (await (await navigator.storage.getDirectory())
    .getFileHandle('untitled-flat.usdc')).getFile()).slice(0, 8).text())), 'PXR-USDC');
});
check('flying, and framing with Ctrl+A', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  await t.page.keyboard.press('q');
  const canvas = await t.page.$('.canvas');
  const box = await canvas.boundingBox();
  const picture = async () => (await canvas.screenshot({ clip: { x: 0, y: 60, width: box.width, height: 400 } })).toString('base64');
  await t.press('a');
  const start = await picture();
  const { mouse, keyboard } = t.page;
  await mouse.move(box.x + 200, box.y + 200);
  await mouse.down({ button: 'right' });
  await t.page.waitForSelector('.flying');
  await keyboard.down('w');
  await t.until(() => new Promise((r) => setTimeout(() => r(true), 400)));
  await keyboard.up('w');
  await mouse.wheel({ deltaY: -100 });
  await t.until(() => /×1\.2/.test(document.querySelector('.flying').textContent));
  await mouse.up({ button: 'right' });
  await t.until(() => !document.querySelector('.flying'));
  const near = await picture();
  assert.ok(near !== start);
  // The key was for flying, not for the tool.
  assert.equal(await t.page.$eval('.tools [aria-pressed=true]', (b) => b.title), 'Select (Q)');
  // Without the button it is for the tool, and nothing moves.
  await keyboard.press('w');
  assert.equal(await t.page.$eval('.tools [aria-pressed=true]', (b) => b.title), 'Move (W)');
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(await picture() === near);
  await t.press('a');
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(await picture() !== near);
  assert.equal(await t.page.evaluate(() => getSelection().toString()), '');
  // Letting go of the button somewhere else is no click there.
  await t.page.evaluate(() => {
    window.locked = [];
    document.addEventListener('pointerlockchange', () => window.locked.push(!!document.pointerLockElement));
    window.menus = 0;
    addEventListener('contextmenu', (e) => { if (!e.defaultPrevented) ++window.menus; });
  });
  const row = await (await t.page.$('.row[title="/World/Ball"]')).boundingBox();
  await mouse.move(box.x + 40, box.y + 200);
  await mouse.down({ button: 'right' });
  await t.page.waitForSelector('.flying');
  await new Promise((r) => setTimeout(r, 200));
  await mouse.move(row.x + 60, row.y + 10, { steps: 5 });
  await mouse.up({ button: 'right' });
  await t.until(() => !document.querySelector('.flying'));
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(await t.page.$('.context'), null);
  assert.equal(await t.page.evaluate(() => window.menus), 0);
  assert.deepEqual(await t.page.evaluate(() => window.locked), [true, false]);
  // A click there still is one.
  await t.menu('.row[title="/World/Ball"]');
});
check('menus that stay the same', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  const entries = () => t.page.$$eval('.context button', (all) => all.map((b) => ({ text: b.textContent, off: b.getAttribute('aria-disabled') === 'true', why: b.title })));
  const names = (all) => all.map((e) => e.text).slice(1).filter((x) => !/activate/i.test(x));
  const seen = [];
  for (const at of ['.row[title="/World"]', '.row[title="/World/Ball"]', '.row[title="/World/Tentacle"]']) {
    await t.menu(at);
    seen.push(await entries());
    await t.page.keyboard.press('Escape');
  }
  await t.below('.tree');
  const box = await (await t.page.$('.tree')).boundingBox();
  await t.page.mouse.click(box.x + box.width / 2, box.y + box.height - 12, { button: 'right' });
  await t.page.waitForSelector('.context');
  seen.push(await entries());
  for (const all of seen) {
    assert.deepEqual(names(all), names(seen[0]));
    // Whatever cannot be used says why.
    assert.deepEqual(all.filter((e) => e.off && !e.why), []);
  }
  const off = (all) => all.filter((e) => e.off).map((e) => e.text);
  assert.ok(off(seen[1]).includes('Load payloads') && !off(seen[2]).includes('Unload payloads'));
  assert.ok(off(seen[3]).includes('Copy path'));
  // Clicking such an entry does nothing at all.
  await t.click('Copy path', '.context');
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(await t.page.$('.context'));
});
check('sending opinions to another layer', async (t) => {
  await t.page.goto(URL_ + '?url=sample/scene.usda');
  await t.ready();
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  await t.menu('.prop .name[data-name="radius"]');
  await t.click('Send opinion', '.context');
  await t.page.waitForSelector('.send-list [aria-label="radius"]');
  const picked = () => t.page.$$eval('.send-list input[aria-label]', (all) => all.filter((i) => i.checked).map((i) => i.ariaLabel));
  assert.deepEqual(await picked(), ['radius']);
  assert.match(await t.page.$eval('.dialog [aria-label=From]', (s) => s.selectedOptions[0].textContent), /animation\.usda/);
  // More than one at once.
  await t.page.click('.send-list [aria-label="xformOpOrder"]');
  await t.page.click('.send-list [aria-label="xformOp:translate"]');
  await t.page.select('.dialog [aria-label=To]', await t.page.$eval('.dialog [aria-label=To]', (s) => [...s.options].find((o) => o.textContent === 'layout.usda').value));
  await t.click('Move', '.dialog');
  await t.until(() => !document.querySelector('.dialog'));
  await t.ready();
  await t.until(() => /layout\.usda/.test(document.querySelector('.prop:has([data-name="radius"])').innerHTML));
  assert.equal(await t.value('radius'), '0.3');
  await t.press('z');
  await t.ready();
  await t.until(() => /animation\.usda/.test(document.querySelector('.prop:has([data-name="radius"])').innerHTML));
});
check('looking for mistakes in a file on disk', async (t) => {
  await t.page.goto(URL_);
  await t.page.evaluate(async () => {
    const file = await (await navigator.storage.getDirectory()).getFileHandle('faulty.usda', { create: true });
    const w = await file.createWritable();
    await w.write(`#usda 1.0
(
    upAxis = "Y"
    metersPerUnit = 1
)
def Xform "World"
{
    def Material "Red" {}
    def Mesh "Bound"
    {
        rel material:binding = </World/Red>
    }
    def Sphere "Outer"
    {
        def Sphere "Inner" {}
    }
    def Shader "Image"
    {
        uniform token info:id = "UsdUVTexture"
        asset inputs:file = @./gone.png@
    }
}
`);
    await w.close();
    window.showOpenFilePicker = async () => [file];
  });
  await t.click('File', '.menus');
  await t.click('Open file', '.menus');
  await t.about('Composed scene', 'faulty.usda');
  await t.ready();
  await t.click('View', '.menus');
  await t.click('Check the stage', '.menus');
  const found = () => t.page.$$eval('.findings h3', (all) => all.map((h) => h.childNodes[1].textContent).sort());
  await t.page.waitForSelector('.findings h3');
  assert.deepEqual(await found(), ['Bound to a material without MaterialBindingAPI', 'Files that are not there', 'Invalid nested gprims', 'No defaultPrim']);
  for (let left = 3; left >= 2; --left) {
    await t.click('Fix', '.findings');
    await t.until((left) => document.querySelectorAll('.findings h3').length === left, left);
  }
  assert.deepEqual(await found(), ['Files that are not there', 'Invalid nested gprims']);
  await t.click('/World/Outer/Inner', '.findings');
  await t.about('Selected prim', 'Inner');
  await t.press('z');
  await t.press('z');
  await t.until(() => !document.querySelector('.save'));
});
check('saving one layer to disk, and a copy of it', async (t) => {
  await t.page.goto(URL_);
  await t.folders();
  await t.page.evaluate(() => {
    window.showSaveFilePicker = async () => (await (await window.showDirectoryPicker()).getDirectoryHandle('layers')).getFileHandle('motion.usda', { create: true });
  });
  await t.click('Open folder');
  await t.ready();
  const menu = async (name, command) => {
    await (await t.page.evaluateHandle((name) => [...document.querySelectorAll('.rail .tab')].find((x) => x.querySelector('.tab-name')?.textContent.trim() === name), name)).click({ button: 'right' });
    await t.page.waitForSelector('.context');
    await t.click(command, '.context');
  };
  await t.row('/World/Ball');
  await t.about('Selected prim', 'Ball');
  await t.type('radius', '0.7');
  await t.page.waitForSelector('.save');
  await t.ready();
  await menu('layout.usda', 'Send edits here');
  await t.ready();
  await t.row('/World/CrateA');
  await t.about('Selected prim', 'CrateA');
  await t.page.keyboard.press('h');
  await t.until(() => /2 layers/.test(document.querySelector('.save')?.textContent));
  await t.ready();
  await menu('layout.usda', 'Save');
  await t.page.waitForSelector('.save-list li');
  assert.equal((await t.text('.save-list li')).length, 1);
  await t.click('Overwrite', '.dialog');
  await t.until(() => /1 layer/.test(document.querySelector('.save')?.textContent));
  assert.match(await t.file('layers', 'layout.usda'), /visibility = "invisible"/);
  await menu('animation.usda', 'Save as');
  await t.until(() => /Saved a copy of animation\.usda as motion\.usda/.test(document.querySelector('.toast')?.textContent));
  assert.match(await t.file('layers', 'motion.usda'), /radius = 0\.3/);
  await t.click('Use it instead', '.toast');
  await t.until(() => [...document.querySelectorAll('.rail .tab-name')].some((x) => x.textContent === 'motion.usda'));
  assert.ok(!(await t.text('.rail .tab-name')).includes('animation.usda'));
  await t.press('z');
  await t.until(() => [...document.querySelectorAll('.rail .tab-name')].some((x) => x.textContent === 'animation.usda'));
});
// Firefox lets pages that are not in front wait, so it gets a few windows. Chrome gets many pages, but not so many that all are slow.
if (firefox) {
  await Promise.all(Array.from({ length: 4 }, async () => {
    const browser = await launch();
    while (checks.length) await checks.shift()(browser);
    await browser.close();
  }));
} else {
  const browser = await launch();
  await Promise.all(Array.from({ length: 12 }, async () => { while (checks.length) await checks.shift()(browser); }));
  await browser.close();
}
