import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getSiteUrl, canonicalPath, jsonLd } from '../src/lib/site.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = path.join(root, 'dist');
const manifest = JSON.parse(await readFile(path.join(root, 'src/content/export-manifest.json'), 'utf8'));
const htmlFor = href => readFile(path.join(dist, decodeURIComponent(href), 'index.html'), 'utf8');
const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

test('canonical URL generation requires an explicit production origin', () => {
  assert.throws(() => getSiteUrl({ NODE_ENV: 'production' }), /PUBLIC_SITE_URL/);
  assert.equal(getSiteUrl({ NODE_ENV: 'development' }), 'http://localhost:3000');
  assert.equal(getSiteUrl({ NODE_ENV: 'production', ALLOW_LOCAL_SITE_URL: 'true' }), 'http://localhost:3000');
  assert.throws(() => getSiteUrl({ NODE_ENV: 'production', VERCEL_ENV: 'production', ALLOW_LOCAL_SITE_URL: 'true' }), /PUBLIC_SITE_URL/);
  assert.throws(() => getSiteUrl({ ALLOW_LOCAL_SITE_URL: 'true', REQUIRE_PUBLIC_SITE_URL: 'true' }), /PUBLIC_SITE_URL/);
  assert.equal(getSiteUrl({ PUBLIC_SITE_URL: 'https://example.com/path' }), 'https://example.com');
  assert.equal(canonicalPath('/notes/hello'), '/notes/hello/');
  assert.throws(() => canonicalPath('/?q=hello'));
  assert.ok(!jsonLd({ value: '</script>' }).includes('</script>'));
});

test('all public posts and notes have static detail pages, metadata and RSS entries', async () => {
  const rss = await readFile(path.join(dist, 'rss.xml'), 'utf8');
  const sitemap = await readFile(path.join(dist, 'sitemap.xml'), 'utf8');
  for (const entry of manifest.entries) {
    const html = await htmlFor(entry.href);
    assert.ok(html.includes(escape(entry.title)), entry.href);
    assert.match(html, /rel="canonical"/);
    assert.match(html, /property="og:type" content="article"/);
    assert.match(html, /application\/ld\+json/);
    const detailHeader = html.match(/<header class="detail-header">([\s\S]*?)<\/header>/)?.[1];
    assert.ok(detailHeader, entry.href);
    assert.ok(detailHeader.includes(`datetime="${new Date(entry.date).toISOString()}"`), entry.href);
    const tagLabel = entry.kind === 'notes' ? '메모 태그' : '글 태그';
    const hasTags = Boolean(entry.tags?.length);
    assert.equal(detailHeader.includes(`aria-label="${tagLabel}"`), hasTags, entry.href);
    assert.equal(html.split(`aria-label="${tagLabel}"`).length - 1, Number(hasTags), entry.href);
    assert.ok(sitemap.includes(escape(entry.href)), entry.href);
    assert.ok(rss.includes(escape(entry.href)), entry.href);
    await access(path.join(dist, 'og', entry.kind, `${entry.slug}.png`));
  }
  assert.equal((rss.match(/<item>/g) ?? []).length, manifest.entries.length);
});

test('home contains only public posts and the 글·메모·소개 navigation', async () => {
  const home = await htmlFor('/');
  assert.equal((home.match(/data-post-card/g) ?? []).length, manifest.entries.filter(entry => entry.kind === 'posts').length);
  assert.match(home, /href="\/notes\/"/);
  assert.match(home, /href="\/notes\/"[^>]*>메모<\/a>/);
  assert.match(home, /href="\/posts\/"[^>]*>글<\/a>/);
  assert.match(home, /name="twitter:card" content="summary"/);
  assert.doesNotMatch(home, /property="og:image"/);
  assert.doesNotMatch(home, /_next\/|react-dom|react\/jsx/);
});

test('memo archive keeps monthly groups on the notes URL and supports an empty collection', async () => {
  const notes = manifest.entries.filter(entry => entry.kind === 'notes');
  const html = await htmlFor('/notes/');
  assert.equal((html.match(/data-post-card/g) ?? []).length, notes.length);
  assert.match(html, /data-tit-archive/);
  assert.match(html, /<h1[^>]*>메모<\/h1>/);
  assert.doesNotMatch(html, /data-result-count|tit-filter-count/);
  assert.match(html, /data-tit-tag=""[^>]*>전체<\/button>/);
  if (!notes.length) assert.match(html, /아직 공개된 메모가 없습니다/);
  for (const entry of notes) assert.ok(html.includes(escape(entry.title)));
});

test('posts, tech and life show yearly groups and public-post category counts', async () => {
  const posts = manifest.entries.filter(entry => entry.kind === 'posts');
  const postsByCategory = { all: posts, tech: posts.filter(entry => entry.section !== '일상'), life: posts.filter(entry => entry.section === '일상') };
  const year = new Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone: 'Asia/Seoul' });
  for (const [category, pathname] of [['all', '/posts/'], ['tech', '/tech/'], ['life', '/life/']]) {
    const html = await htmlFor(pathname);
    const entries = postsByCategory[category];
    assert.equal((html.match(/data-post-card/g) ?? []).length, entries.length);
    const years = [...new Set(entries.map(entry => year.format(new Date(entry.date))))].sort().reverse();
    assert.deepEqual([...html.matchAll(/data-archive-year="(\d+)"/g)].map(match => match[1]), years);
    assert.match(html, /<h1[^>]*>글<\/h1>/);
    assert.match(html, /aria-label="글 분류"/);
    const selected = [...html.matchAll(/<a\b[^>]*data-post-category="([^"]+)"[^>]*>/g)].filter(match => match[0].includes('aria-current="page"'));
    assert.deepEqual(selected.map(match => match[1]), [category]);
    for (const [name, categoryPosts] of Object.entries(postsByCategory)) {
      assert.match(html, new RegExp(`data-category-count="${name}"[^>]*>${categoryPosts.length}<`));
    }
  }
});

test('images reference exported assets and never expose Obsidian size markers', async () => {
  for (const entry of manifest.entries) {
    const html = await htmlFor(entry.href);
    assert.doesNotMatch(html, /title="obsidian-size=/);
    assert.doesNotMatch(html, /!\[\[blog\/assets\//);
    for (const match of html.matchAll(/<img\b[^>]*src="(\/blog-assets\/[^"#?]+)"/g)) {
      await access(path.join(dist, decodeURIComponent(match[1])));
    }
  }
});

test('legacy generated directories are absent from deployed output', async () => {
  const files = await readdir(dist);
  for (const name of ['_next', 'post-assets', 'search']) assert.ok(!files.includes(name), name);
});
