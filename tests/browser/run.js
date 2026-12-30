// End-to-end checks in a real headless Chromium with real pointer events.
// CHROME_PATH=/path/to/chrome npm run test:browser
// SCREENSHOTS=folder also saves pictures.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { serve } from '../../tools/serve.js';
import { phantomSources } from '../../src/phantom.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const fixtures = join(root, 'tests/fixtures');
const executablePath = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find((p) => p && existsSync(p));
const shots = process.env.SCREENSHOTS;
if (shots) mkdirSync(shots, { recursive: true });

const server = await serve(0, '/slicebox'); // a sub-path, like a GitHub Pages project site
const origin = `http://localhost:${server.address().port}`;
const browser = await chromium.launch({ executablePath, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
let failed = 0;
let passed = 0;
async function check(name, run) {
  try { await run(); passed++; console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 6).join('\n     ')}`); }
}
const near = (a, b, tolerance, what = '') => assert.ok(Math.abs(a - b) <= tolerance, `${what} ${a} is not within ${tolerance} of ${b}`);

async function open(options) {
  const context = await browser.newContext({ acceptDownloads: true, ...options });
  const page = await context.newPage();
  page.trouble = [];
  page.requests = [];
  page.on('pageerror', (e) => page.trouble.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') page.trouble.push(m.text()); });
  page.on('request', (r) => page.requests.push({ url: r.url(), method: r.method() }));
  await page.goto(`${origin}/slicebox/`);
  page.shot = async (name) => { if (!shots) return; await page.evaluate(() => { document.querySelector('#toast').textContent = ''; }); await page.screenshot({ path: join(shots, `${name}.png`) }); };
  page.ready = () => page.waitForFunction(() => window.slicebox.app.surface && document.querySelector('#busy').hidden, null, { timeout: 90000 });
  page.settle = async () => { await page.waitForTimeout(700); };
  return page;
}

/** Screen point for a patient position in the phantom, worked out here and not by the app. */
async function phantomPoint(page, plane, mm) {
  const box = await page.locator(`#${plane}`).boundingBox();
  const size = { axial: [128, 160], coronal: [128, 120], sagittal: [160, 120] }[plane];
  const scale = Math.min((box.width - 12) / size[0], (box.height - 12) / size[1]);
  const [h, v] = { axial: [mm[0], mm[1]], coronal: [mm[0], -mm[2]], sagittal: [mm[1], -mm[2]] }[plane];
  return { x: box.x + box.width / 2 + h * scale, y: box.y + box.height / 2 + v * scale, scale };
}
const setSlider = (page, id, value) => page.locator(id).evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
async function sliceAt(page, plane, mm) {
  // Slice index from the phantom's published grid: 160 x 160 x 80 voxels of 0.8 x 1.0 x 1.5 mm, centred on 0.
  const [n, s, value] = { axial: [80, 1.5, mm[2]], coronal: [160, 1, mm[1]], sagittal: [160, 0.8, mm[0]] }[plane];
  await setSlider(page, `#${plane}-slider`, Math.round(value / s + (n - 1) / 2));
  await page.waitForTimeout(80);
}
async function dragBetween(page, a, b) {
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
}
const readout = async (page) => { await page.waitForTimeout(60); return page.locator('#readout-value').innerText(); };
/** Fraction of bright pixels in part of an element, from a real screenshot decoded in the page. */
async function brightness(page, selector, region = [0, 0, 1, 1]) {
  const png = (await page.locator(selector).screenshot()).toString('base64');
  return page.evaluate(async ([data, r]) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const c = document.createElement('canvas');
    c.width = image.width; c.height = image.height;
    const x = c.getContext('2d');
    x.drawImage(image, 0, 0);
    const w = Math.max(1, Math.round((r[2] - r[0]) * c.width));
    const h = Math.max(1, Math.round((r[3] - r[1]) * c.height));
    const p = x.getImageData(Math.round(r[0] * c.width), Math.round(r[1] * c.height), w, h).data;
    let sum = 0;
    for (let i = 0; i < p.length; i += 4) sum += p[i] > 60 ? 1 : 0;
    return sum / (p.length / 4);
  }, [png, region]);
}
function stlVolume(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const n = v.getUint32(80, true);
  assert.equal(bytes.length, 84 + 50 * n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const t = Array.from({ length: 9 }, (_, f) => v.getFloat32(96 + i * 50 + f * 4, true));
    sum += (t[0] * (t[4] * t[8] - t[5] * t[7]) + t[1] * (t[5] * t[6] - t[3] * t[8]) + t[2] * (t[3] * t[7] - t[4] * t[6])) / 6;
  }
  return sum;
}

// ---------- Desktop ----------
const page = await open({ viewport: { width: 1440, height: 900 } });
await page.waitForTimeout(400);
await page.shot('01-start');

await check('start page shows the disclaimer and three bundled scans', async () => {
  assert.match(await page.locator('footer').innerText(), /Not a medical device/);
  assert.equal(await page.locator('[data-sample]').count(), 3);
});

await page.click('[data-sample=phantom]');
await page.ready();
await page.settle();

await check('phantom is labeled synthetic', async () => {
  assert.match(await page.locator('#scan-source').innerText(), /Synthetic.*not a scan/);
});

await check('HU readout: air, water, cube, sphere and rod read their design values', async () => {
  await sliceAt(page, 'axial', [0, 0, 0.75]);
  for (const [name, mm, hu] of [['air', [0, 76, 0], -1000], ['water', [30, -30, 0], 0], ['cube', [-32, 40, 0], 300], ['sphere', [25, 35, 0], 1000], ['rod', [-45, -60, 0], 1500]]) {
    const p = await phantomPoint(page, 'axial', mm);
    await page.mouse.move(p.x, p.y);
    assert.equal(await readout(page), `${hu} HU`, name);
  }
});

const targets = {
  axial: { at: [0, 0, 0.75], a: [-45, -60, 0], b: [-9, -12, 0] },
  coronal: { at: [0, -60, 0], a: [10, -60, -24], b: [46, -60, 24] },
  sagittal: { at: [10, 0, 0], a: [10, -60, -24], b: [10, -24, 24] },
};
const drawn = [];
for (const [plane, t] of Object.entries(targets)) {
  await check(`ruler drawn with the mouse on the ${plane} view reads 60 mm`, async () => {
    await page.click('[data-tool=measure]');
    await sliceAt(page, plane, t.at);
    const [a, b] = [await phantomPoint(page, plane, t.a), await phantomPoint(page, plane, t.b)];
    await dragBetween(page, a, b);
    const text = await page.locator('.measurements li').last().locator('b').innerText();
    drawn.push(`${plane} ${text}`);
    near(parseFloat(text), 60, 0.3, plane);
  });
}
console.log(`     measured: ${drawn.join(', ')}`);

await check('a measurement end can be dragged, and measurements can be deleted', async () => {
  const t = targets.axial;
  await sliceAt(page, 'axial', t.at);
  const b = await phantomPoint(page, 'axial', t.b);
  await dragBetween(page, b, { x: b.x + 10 * b.scale, y: b.y });
  near(parseFloat(await page.locator('.measurements li').first().locator('b').innerText()), Math.hypot(46, 48), 0.5);
  await dragBetween(page, { x: b.x + 10 * b.scale, y: b.y }, b);
  await page.locator('.measurements li').last().getByText('Delete').click();
  assert.equal(await page.locator('.measurements li').count(), 2);
});

await check('“Measure the phantom” fills in results within 0.1 mm and 1% volume', async () => {
  await page.click('#phantom-run');
  const rows = await page.locator('#phantom-rows tr').allInnerTexts();
  console.log(`     ${rows.map((r) => r.replace(/\s+/g, ' ')).join(' | ')}`);
  for (const row of rows) {
    const [truth, measured] = row.split('\t').slice(1).map(parseFloat);
    near(measured, truth, row.includes('mL') ? truth * 0.01 : 0.1, row);
  }
});
await page.locator('#phantom-panel').scrollIntoViewIfNeeded();
await page.mouse.move(5, 5);
await page.shot('04-phantom-measured');

await check('3D is not mirrored: from the front, the patient-right cube is on the left', async () => {
  await page.click('[data-face=front]');
  const halves = async (threshold) => {
    await page.locator('#threshold-number').fill(String(threshold));
    await page.locator('#threshold-number').press('Enter');
    await page.waitForTimeout(1200);
    return [await brightness(page, '#three', [0, 0.2, 0.5, 0.8]), await brightness(page, '#three', [0.5, 0.2, 1, 0.8])];
  };
  // The 300 HU cube at x = -32 mm (patient right) shows at 200 HU but not at 500 HU.
  const [without, withCube] = [await halves(500), await halves(200)];
  const gain = withCube.map((v, i) => v - without[i]);
  assert.ok(gain[0] > 0.01, `left half gains ${gain[0]}`);
  assert.ok(Math.abs(gain[1]) < gain[0] / 3, `right half gains ${gain[1]}`);
});

await check('exported STL of the sphere has the right volume in mm³', async () => {
  await page.locator('#threshold-number').fill('500');
  await page.locator('#threshold-number').press('Enter');
  await page.check('#largest');
  await page.waitForTimeout(1200);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export-stl')]);
  const bytes = readFileSync(await download.path());
  const volume = stlVolume(bytes);
  const truth = (4 / 3) * Math.PI * 8000;
  console.log(`     STL volume ${volume.toFixed(0)} mm³, true ${truth.toFixed(0)} (${((volume / truth - 1) * 100).toFixed(2)}%)`);
  near(volume, truth, truth * 0.01);
});

await check('real CT opens with one click, shows its source and license', async () => {
  await page.click('#open-again');
  await page.click('[data-sample=ct]');
  await page.ready();
  await page.settle();
  assert.match(await page.locator('#series-info').innerText(), /512 × 512 × 140 voxels, 231 × 231 × 140 mm/);
  assert.match(await page.locator('#scan-source').innerText(), /plastic skull.*BSD 2-Clause/);
  assert.equal(await page.locator('#export-stl').isEnabled(), true);
  assert.ok(await brightness(page, '#three') > 0.1);
});
await page.shot('02-ct-surface');

await check('window presets, scrolling and keyboard change the picture', async () => {
  const picture = () => page.locator('#axial').evaluate((c) => c.toDataURL());
  const one = await picture();
  await page.getByRole('button', { name: 'Soft tissue' }).click();
  await page.waitForTimeout(100);
  const two = await picture();
  assert.notEqual(one, two);
  assert.equal(await page.locator('#level').inputValue(), '40');
  const box = await page.locator('#axial').boundingBox();
  await page.mouse.move(box.x + 100, box.y + 100);
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(100);
  assert.notEqual(await page.locator('#axial-number').innerText(), '71 of 140');
  const before = parseInt(await page.locator('#coronal-number').innerText(), 10);
  await page.locator('#coronal').focus();
  await page.keyboard.press('ArrowUp');
  await page.waitForTimeout(100);
  assert.equal(parseInt(await page.locator('#coronal-number').innerText(), 10), before + 1);
  await page.click('[data-tool=window]');
  await dragBetween(page, { x: box.x + 100, y: box.y + 100 }, { x: box.x + 200, y: box.y + 100 });
  assert.notEqual(await page.locator('#width').inputValue(), '400');
  await page.getByRole('button', { name: 'Bone', exact: true }).click();
  await page.click('[data-tool=cross]');
});

await check('volume rendering, cut plane and rotation all change the 3D picture', async () => {
  await page.click('[data-enlarge=three]');
  const picture = async () => { await page.waitForTimeout(2500); return (await page.locator('#three').screenshot()).toString('base64'); };
  const surface = await picture();
  await page.click('[data-mode=volume]');
  const volume = await picture();
  assert.notEqual(surface, volume);
  assert.ok(await brightness(page, '#three') > 0.08);
  await page.shot('03-ct-volume');
  await page.selectOption('#volume-style', 'mip');
  assert.notEqual(volume, await picture());
  await page.click('[data-mode=surface]');
  await page.selectOption('#cut', 'top');
  const box = await page.locator('#three').boundingBox();
  await dragBetween(page, { x: box.x + 300, y: box.y + 200 }, { x: box.x + 300, y: box.y + 290 });
  const cut = await picture();
  assert.notEqual(surface, cut);
  await page.shot('05-ct-cutaway');
  await page.click('[data-enlarge=three]');
});

await check('real MRI opens, with its license and an honest note about rotation', async () => {
  await page.click('#open-again');
  await page.click('[data-sample=mr]');
  await page.ready();
  await page.waitForTimeout(3500);
  assert.match(await page.locator('#series-info').innerText(), /274 × 384 × 384 voxels, 192 × 256 × 256 mm/);
  assert.match(await page.locator('#scan-source').innerText(), /de-faced.*PDDL/);
  assert.match(await page.locator('#scan-notes').innerText(), /rotated 7\.\d° from the body axes/);
  assert.match(await page.locator('#readout-value').innerText(), /signal$/); // MR has no HU
});
await page.shot('06-mri');

await check('unreadable files are explained by name and reason', async () => {
  await page.click('#open-again');
  await page.setInputFiles('#files-input', ['unsupported-j2k.dcm', 'unsupported-jpegls.dcm', 'bad-not-dicom.txt', 'bad-truncated.dcm', 'bad-rgb.dcm'].map((n) => join(fixtures, n)));
  await page.locator('#problems[open]').waitFor();
  const text = await page.locator('#problems').innerText();
  for (const part of ['JPEG 2000 Lossless', 'JPEG-LS Lossless', 'not a DICOM file', 'cut off', 'Color images', 'unsupported-j2k.dcm']) assert.ok(text.includes(part), part);
});
await page.shot('07-errors');
await page.locator('#problems button').click();

const folder = mkdtempSync(join(tmpdir(), 'slicebox-'));
for (const [i, s] of phantomSources().entries()) writeFileSync(join(folder, `IMG${i}`), await s.read());
writeFileSync(join(folder, 'notes.txt'), 'hello');

await check('a folder from disk opens, and the stray text file is reported', async () => {
  await page.setInputFiles('#folder-input', folder);
  await page.locator('#problems[open]').waitFor();
  assert.match(await page.locator('#problems').innerText(), /some files were skipped[\s\S]*notes\.txt/);
  await page.locator('#problems button').click();
  assert.match(await page.locator('#series-info').innerText(), /160 × 160 × 80 voxels, 128 × 160 × 120 mm/);
});

await check('a folder dropped on the page opens', async () => {
  await page.click('#open-again');
  await page.evaluate(() => { window.slicebox.app.surface = null; });
  const cdp = await page.context().newCDPSession(page);
  const data = { items: [], files: [folder], dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, x: 400, y: 300, data });
  await page.locator('#problems[open]').waitFor();
  await page.locator('#problems button').click();
  assert.equal(await page.locator('#viewer').isVisible(), true);
});

await check('“Back to scan” returns to the open scan', async () => {
  await page.click('#open-again');
  assert.equal(await page.locator('#start').isVisible(), true);
  await page.click('#open-again');
  assert.equal(await page.locator('#viewer').isVisible(), true);
});

await check('about dialog lists supported and unsupported transfer syntaxes', async () => {
  await page.click('#about-open');
  assert.match(await page.locator('#supported').innerText(), /JPEG Lossless SV1/);
  assert.match(await page.locator('#unsupported').innerText(), /JPEG 2000/);
});
await page.shot('08-about');
await page.locator('#about form button').click();

await check('nothing was uploaded: only GET requests to this site', async () => {
  const outside = page.requests.filter((r) => !(r.url.startsWith(origin) || r.url.startsWith('blob:') || r.url.startsWith('data:')) || r.method !== 'GET');
  assert.deepEqual(outside, []);
});
await check('no script errors on desktop', async () => assert.deepEqual(page.trouble, []));
await page.context().close();

// ---------- Phone ----------
const phone = await open({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const fits = () => phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
await phone.waitForTimeout(400);
await phone.shot('09-phone-start');

await check('phone: start page fits the width', async () => assert.ok(await fits()));
await phone.tap('[data-sample=phantom]');
await phone.ready();
await phone.settle();

await check('phone: ruler works by touch and reads 60 mm', async () => {
  await phone.tap('[data-tool=measure]');
  await phone.evaluate(() => document.querySelector('main').scrollTo(0, 0));
  await sliceAt(phone, 'axial', targets.axial.at);
  const [a, b] = [await phantomPoint(phone, 'axial', targets.axial.a), await phantomPoint(phone, 'axial', targets.axial.b)];
  const cdp = await phone.context().newCDPSession(phone);
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  await touch('touchStart', [{ x: a.x, y: a.y }]);
  await touch('touchMove', [{ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }]);
  await touch('touchMove', [{ x: b.x, y: b.y }]);
  await touch('touchEnd', []);
  near(parseFloat(await phone.locator('.measurements b').first().innerText()), 60, 0.6);
  // Pinch zooms without adding a measurement
  const c = { x: 195, y: 330 };
  await touch('touchStart', [{ x: c.x - 40, y: c.y, id: 0 }]);
  await touch('touchStart', [{ x: c.x - 40, y: c.y, id: 0 }, { x: c.x + 40, y: c.y, id: 1 }]);
  await touch('touchMove', [{ x: c.x - 80, y: c.y, id: 0 }, { x: c.x + 80, y: c.y, id: 1 }]);
  await touch('touchEnd', []);
  near(await phone.evaluate(() => window.slicebox.views.axial.zoom), 2, 0.1, 'zoom');
  assert.equal(await phone.locator('.measurements li').count(), 1);
});
await check('phone: viewer fits the width in every tab', async () => {
  for (const tab of ['Coronal', 'Sagittal', '3D', 'Axial']) {
    await phone.locator('.tabs').getByText(tab, { exact: true }).tap();
    assert.ok(await fits(), tab);
  }
});

await phone.tap('#open-again');
await phone.tap('[data-sample=mr]');
await phone.ready();
await phone.locator('.tabs').getByText('Sagittal').tap();
await phone.settle();
await phone.shot('10-phone-mri');
await phone.tap('#open-again');
await phone.tap('[data-sample=ct]');
await phone.ready();
await phone.locator('.tabs').getByText('3D').tap();
await phone.settle();
await check('phone: real CT surface is visible in the 3D tab', async () => assert.ok(await brightness(phone, '#three') > 0.1));
await phone.shot('11-phone-ct-3d');
await check('no script errors on phone', async () => assert.deepEqual(phone.trouble, []));

await browser.close();
server.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
