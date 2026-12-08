import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { root } from './content-environment.mjs';
import { serveStatic } from './test-support.mjs';

const manifest = JSON.parse(await readFile(path.join(root, 'apps/blog/src/content/export-manifest.json'), 'utf8'));
const server = await serveStatic(path.join(root, 'apps/blog/dist'));
const artifacts = process.env.BROWSER_ARTIFACT_DIR || path.join(root, '.playwright-mcp/astro');
await mkdir(artifacts, { recursive: true });
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['clipboard-read', 'clipboard-write'] });
// Tests focus on the site; comment/analytics network availability is not a prerequisite.
await context.route('https://giscus.app/**', route => route.abort());
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));

async function verifyScrollHeader() {
  const header = page.locator('[data-site-header]');
  const scrollTo = top => page.evaluate(async top => {
    window.scrollTo({ top, behavior: 'instant' });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, top);
  const waitForVisibility = hidden => page.waitForFunction(hidden => {
    const header = document.querySelector('[data-site-header]');
    if (!header) return false;
    const { top, bottom } = header.getBoundingClientRect();
    return hidden ? bottom < 0.5 : Math.abs(top) < 0.5 && bottom > 0;
  }, hidden);

  await scrollTo(0);
  assert.equal(await header.evaluate(element => getComputedStyle(element).position), 'sticky');
  assert.equal(await header.evaluate(element => element.getBoundingClientRect().top), 0);
  const scrollRoom = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
  const down = Math.min(240, scrollRoom);
  if (down <= await header.evaluate(element => element.offsetHeight + 64)) return;

  await scrollTo(down);
  await waitForVisibility(true);
  await scrollTo(down - 24);
  await waitForVisibility(false);

  const search = header.locator('[data-search-toggle]');
  await search.click();
  await header.locator('#site-search-form').waitFor();
  await scrollTo(down);
  assert.equal(await header.getAttribute('data-scroll-hidden'), null, 'Keep open search visible on scroll');
  await waitForVisibility(false);
  await search.click();
  await search.evaluate(element => element.blur());

  await scrollTo(0);
  await scrollTo(down);
  await waitForVisibility(true);
  await page.locator('.skip-link').focus();
  await page.keyboard.press('Tab');
  await waitForVisibility(false);
  const brand = header.locator('[data-brand]');
  assert.ok(await brand.evaluate(element => element === document.activeElement));
  await brand.evaluate(element => element.blur());
  await scrollTo(0);
}

try {
  await page.goto(server.url, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-theme-toggle]');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  assert.deepEqual(await page.locator('nav[aria-label="주 메뉴"] a:not([data-brand])').allTextContents().then(values => values.map(v => v.trim())), ['글', '메모', '소개']);
  assert.equal(await page.locator('.post-category-tab[aria-current="page"]').evaluate(tab => getComputedStyle(tab).borderBottomColor), 'rgb(65, 88, 108)');
  const postEntries = manifest.entries.filter(entry => entry.kind === 'posts');
  const yearFormatter = new Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone: 'Asia/Seoul' });
  const expectedYears = [...new Set(postEntries.map(entry => yearFormatter.format(new Date(entry.date))))].sort().reverse();
  const visibleYears = page.locator('[data-archive-year]:visible');
  assert.deepEqual(await visibleYears.locator('h2').allTextContents(), expectedYears);
  await verifyScrollHeader();
  await page.screenshot({ path: path.join(artifacts, 'home-desktop.png') });

  await page.locator('[data-theme-toggle]').click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.screenshot({ path: path.join(artifacts, 'home-desktop-dark.png') });
  const origin = await page.evaluate(() => performance.timeOrigin);
  await page.locator('nav[aria-label="주 메뉴"] a[href="/notes/"]').click();
  await page.waitForURL('**/notes/');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  assert.equal(await page.evaluate(() => performance.timeOrigin), origin, 'Astro navigation should not reload the document');
  const noteCount = manifest.entries.filter(entry => entry.kind === 'notes').length;
  assert.equal(await page.locator('main h1').innerText(), '메모');
  await page.locator('[data-tit-archive]').waitFor();
  await page.waitForFunction(() => {
    const tab = document.querySelector('.tit-filter[aria-pressed="true"]');
    return tab && getComputedStyle(tab).borderBottomColor === 'rgb(180, 201, 217)';
  });
  assert.equal(await page.locator('nav[aria-label="주 메뉴"] a[aria-current="page"]').evaluate(link => getComputedStyle(link, '::after').backgroundColor), 'rgb(180, 201, 217)');
  if (!noteCount) assert.match(await page.locator('main').innerText(), /아직 공개된 메모가 없습니다/);
  await page.locator('[data-brand]').click();
  await page.waitForURL(server.url + '/');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');

  const tag = page.locator('[data-archive-year] a[href^="/tags/"]').first();
  if (await tag.count()) {
    const tagHref = await tag.getAttribute('href');
    await tag.click();
    await page.waitForURL(url => url.pathname === tagHref);
    await page.locator('[data-brand]').click();
    await page.waitForURL(server.url + '/');
  }

  const entry = postEntries[0];
  if (entry) {
    await page.locator('[data-search-toggle]').click();
    const search = page.locator('#site-search');
    await search.fill(entry.title);
    await search.press('Enter');
    await page.waitForTimeout(350);
    assert.match(await page.locator('main').innerText(), new RegExp(entry.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    for (const year of await visibleYears.all()) assert.ok(await year.locator('[data-post-card]:visible').count());

    await search.fill('no-year-matches-39da7be4');
    await page.getByText('검색 결과가 없습니다.').waitFor();
    assert.equal(await visibleYears.count(), 0);
    await page.locator('[data-search-clear]').click();
    assert.deepEqual(await visibleYears.locator('h2').allTextContents(), expectedYears);

    await page.locator('[data-search-toggle]').click();
    await search.fill(entry.title);
    await page.locator('[data-post-category="tech"]').click();
    await page.waitForURL(url => url.pathname === '/tech/' && url.searchParams.get('q') === entry.title);

    await page.goto(server.url + entry.href, { waitUntil: 'networkidle' });
    assert.match(await page.locator('h1').innerText(), new RegExp(entry.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }

  // Choose a real exported article containing a code example, not a fixed historical slug.
  let codeEntry;
  let imageEntry;
  for (const item of manifest.entries) {
    const markdown = await readFile(path.join(root, 'apps/blog/src/content', item.file), 'utf8');
    if (!codeEntry && /^```/m.test(markdown)) codeEntry = item;
    if (!imageEntry && /obsidian-size=\d+/.test(markdown)) imageEntry = item;
  }
  if (codeEntry) {
    await page.goto(server.url + codeEntry.href, { waitUntil: 'networkidle' });
    const copy = page.locator('.code-copy-button').first();
    await copy.waitFor();
    const code = await page.locator('.content pre code').first().textContent();
    await copy.click();
    await page.waitForFunction(() => document.querySelector('.code-copy-button')?.getAttribute('data-state') === 'copied');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), code);
  }
  if (imageEntry) {
    await page.goto(server.url + imageEntry.href, { waitUntil: 'networkidle' });
    const image = page.locator('.content img[width]').first();
    await image.waitFor();
    const dimensions = await image.evaluate(img => ({ width: img.width, target: Number(img.getAttribute('width')), viewport: innerWidth, complete: img.complete, naturalWidth: img.naturalWidth }));
    assert.ok(dimensions.complete && dimensions.naturalWidth > 0, 'Local image must load');
    assert.ok(dimensions.width <= dimensions.target + 1, 'Specified Obsidian image width must be respected');
    const trigger = page.locator('.post-image-trigger').first();
    await trigger.click();
    await page.locator('.post-image-dialog[open]').waitFor();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.post-image-dialog')?.hasAttribute('open'));
    assert.equal(await trigger.evaluate(element => document.activeElement === element), true);
    await page.screenshot({ path: path.join(artifacts, 'article-desktop.png') });
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.url, { waitUntil: 'networkidle' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, 'Mobile home must not overflow');
  await verifyScrollHeader();
  await page.locator('nav[aria-label="주 메뉴"] a[href="/notes/"]').click();
  await page.waitForURL('**/notes/');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, 'Mobile notes must not overflow');
  if (imageEntry) {
    await page.goto(server.url + imageEntry.href, { waitUntil: 'networkidle' });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, 'Mobile article must not overflow');
    const image = page.locator('.content img[width]').first();
    assert.ok(await image.evaluate(img => img.getBoundingClientRect().width <= innerWidth));
    await page.screenshot({ path: path.join(artifacts, 'article-mobile.png') });
  }
  await page.goto(server.url, { waitUntil: 'networkidle' });
  await page.locator('[data-theme-toggle]').click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(artifacts, 'home-mobile.png') });
  assert.deepEqual(errors, [], 'Browser runtime errors');
  console.log(JSON.stringify({ desktop: 'passed', mobile: 'passed', search: 'passed', themeAndNavigation: 'passed', codeCopy: Boolean(codeEntry), imageWidthAndDialog: Boolean(imageEntry), notes: noteCount, browserErrors: errors, screenshots: artifacts }));
} finally {
  await context.close();
  await browser.close();
  await server.close();
}
