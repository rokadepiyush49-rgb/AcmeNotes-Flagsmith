#!/usr/bin/env node
// Records the ~37 s demo video in one take (slides + live demo + Flagsmith dashboard).
//   docker compose up -d && npm run setup && node video/record.mjs   ->  video/demo.mp4
import { readFile, readdir, rm, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { ROOT, BASE, DEMO_URL, call, asList, ensureLogin, setting } from '../scripts/lib/admin.mjs';

const OUT = path.join(ROOT, 'video');
const RAW = path.join(OUT, 'raw');
const slide = (s) => pathToFileURL(path.join(OUT, 'slides.html')).href + `?s=${s}`;

// Pick QA identities that Flagsmith puts in each variation (read live, not hardcoded).
await ensureLogin();
const envKey = (await readFile(path.join(ROOT, 'demo', 'env.js'), 'utf8')).match(/"environmentKey": "([^"]+)"/)[1];
const pick = {};
for (let i = 1; i < 60 && Object.keys(pick).length < 2; i++) {
  const r = await call('GET', `/identities/?identifier=video_${i}`, undefined, { environmentKey: envKey });
  const f = Object.fromEntries(r.flags.map((x) => [x.feature.name, x.variant]));
  if (f.web_home_promo === 'control' && !pick.control) pick.control = `video_${i}`;
  if (f.web_home_promo === 'free_delivery' && f.web_restaurant_menu === 'photo_menu' && !pick.variant) pick.variant = `video_${i}`;
}
// The comparison experiment to show in Flagsmith's dashboard.
const parity = asList(await call('GET', '/organisations/')).find((o) => o.name === 'Parity checks');
const project = asList(await call('GET', `/projects/?organisation=${parity.id}`))[0];
const env = asList(await call('GET', `/environments/?project=${project.id}`)).find((e) => e.name === 'RepairWise simulation');
const exp = asList(await call('GET', `/environments/${env.api_key}/experiments/`)).find((e) => e.status === 'running' && /fs-web-experiments/.test(e.name));

await rm(RAW, { recursive: true, force: true });
await mkdir(RAW, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, recordVideo: { dir: RAW, size: { width: 1280, height: 720 } } });
const page = await context.newPage();
const wait = (ms) => page.waitForTimeout(ms);
const caption = (text) =>
  page.evaluate((t) => {
    let el = document.getElementById('__cap');
    if (!el) {
      el = document.createElement('div');
      el.id = '__cap';
      el.style.cssText = 'position:fixed;left:24px;top:24px;z-index:2147483647;max-width:520px;padding:14px 18px;border-radius:14px;background:#0a0a0f;color:#f4f1ea;font:700 22px/1.3 system-ui,sans-serif;box-shadow:0 10px 40px rgba(0,0,0,.35)';
      document.body.appendChild(el);
    }
    el.innerHTML = t;
  }, text);

// 1-3: title, problem, what I built
await page.goto(slide('title')); await wait(3500);
await page.goto(slide('problem')); await wait(4500);
await page.goto(slide('built')); await wait(4000);

// 4: same page, two visitors, two variations
await page.goto(`${DEMO_URL}/?fs_identity=${pick.control}`);
await page.evaluate(() => window.fswe.ready);
await caption('Visitor A: <span style="color:#b8a4ff">control</span>');
await page.mouse.wheel(0, 520); await wait(2200);
await page.goto(`${DEMO_URL}/?fs_identity=${pick.variant}`);
await page.evaluate(() => window.fswe.ready);
await page.mouse.wheel(0, 520);
await caption('Visitor B: <span style="color:#ff6a3d">free_delivery</span><br><small style="font-weight:500">changed by a Flagsmith flag, no deploy</small>');
await wait(2800);

// 5: split-URL test
await caption('Split-URL test: /restaurant.html → /restaurant-b.html');
await page.click('#hero-cta');
await page.waitForURL(/restaurant-b/);
await caption('Split-URL test: sent to <span style="color:#ff6a3d">/restaurant-b.html</span>');
await wait(2500);

// 6: visual editor
await page.goto(`${DEMO_URL}/?fs_edit=1&fs_identity=`);
await caption('Visual editor: click, edit, copy JSON');
await wait(600);
await page.locator('#pick').click();
await page.locator('#hero-title').hover(); await wait(500);
await page.locator('#hero-title').click();
await page.locator('#text').fill('Biryani at your door in 15 minutes');
await page.locator('#add').click();
await wait(2600);
await page.goto(`${DEMO_URL}/?fs_edit=0`);

// 7: how Flagsmith fits in
await page.goto(slide('fit')); await wait(4000);

// 8: Flagsmith's own dashboard computing the result
await page.goto(`${BASE}/login`);
await page.locator('input:not([type="password"])').first().fill(setting('ADMIN_EMAIL'));
await page.locator('input[type="password"]').fill(setting('ADMIN_PASSWORD'));
await page.keyboard.press('Enter');
await page.waitForURL((u) => !u.pathname.startsWith('/login'));
await page.goto(`${BASE}/project/${project.id}/environment/${env.api_key}/experiments/${exp.id}`);
await page.getByText('Winner Probability').first().waitFor({ timeout: 15000 }).catch(() => {});
await caption('Flagsmith Experimentation: 544 visitors,<br>winner found from this script\'s events');
await wait(4500);

// 9-10: proof and close
await page.goto(slide('proof')); await wait(4500);
await page.goto(slide('end')); await wait(3000);

await context.close();
await browser.close();

const [webm] = (await readdir(RAW)).filter((f) => f.endsWith('.webm'));
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', path.join(RAW, webm), '-vf', 'setpts=PTS/1.065', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-movflags', '+faststart', path.join(OUT, 'demo.mp4')]);
await rm(RAW, { recursive: true, force: true });
const secs = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path.join(OUT, 'demo.mp4')]).toString().trim();
console.log(`video/demo.mp4 (${Number(secs).toFixed(1)} s)`);
