// PLAN S-01: SEO gate over the built site (web/dist/**/*.html, sitemap.xml, robots.txt). One summary line per page;
// any violation exits 2 so tools/build_web.sh stops. Usage: node tools/seo_audit.mjs [dist]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITE } from './static_shell.mjs';
import { pageInfo } from './seo/sitemap.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.resolve(process.argv[2] ?? path.join(root, 'web/dist'));
// Visible no-JS text floor per page (characters after dropping head / script / style); home was 53 before S-01.
// Localized home / select (S-02) need 600: CJK says the same in fewer characters.
const MIN_TEXT = { 'index.html': 800, 'select.html': 600 };
for (const b of ['index', 'select']) for (const l of ['zh', 'ja', 'ko']) MIN_TEXT[`${b}.${l}.html`] = 600;
// S-03 project / chip pages: 300 characters of body each, and snippet caps that count CJK glyphs as double width
// (title 32 / description 110 in zh / ja / ko, description 155 in English). Older pages keep the 60 / 160 rule.
const TOPIC = /^(projects|chips)(\/|\.|$)/;
const TOPIC_TEXT = 300;
const titles = new Map();
// CJK symbols and full-width forms (、。「」（），：！？ and friends); ″ × ° are outside these blocks on purpose.
const FULLWIDTH = /[　-〿！-｠]/;

const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.html') ? [path.join(d, e.name)] : []));
const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const meta = (html, key) => {
  const tag = html.match(new RegExp(`<meta (?:name|property)="${key}"[^>]*>`))?.[0];
  return tag ? decode(tag.match(/content="([^"]*)"/)?.[1] ?? '') : null;
};
const visibleText = (html) =>
  decode(
    html
      .replace(/<head\b[\s\S]*?<\/head>/i, ' ')
      .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim();

/** Built file for a site URL path (pages are served without .html), or null. */
function fileFor(urlPath) {
  const p = decodeURIComponent(urlPath).replace(/^\/+/, '');
  for (const c of p === '' ? ['index.html'] : [p, `${p}.html`, path.join(p, 'index.html')]) {
    const f = path.join(dist, c);
    if (f.startsWith(dist) && fs.existsSync(f) && fs.statSync(f).isFile()) return f;
  }
  return null;
}

const files = walk(dist).sort();
const pages = new Map(files.map((f) => [f, fs.readFileSync(f, 'utf8')]));
const infoOf = new Map([...pages].map(([f, h]) => [f, pageInfo(h)]));
let bad = 0;

for (const [file, html] of pages) {
  const rel = path.relative(dist, file);
  const info = infoOf.get(file);
  const errs = [];
  const lang = html.match(/<html[^>]*\slang="([^"]*)"/)?.[1];
  if (!lang) errs.push('<html lang> missing');
  const title = decode(html.match(/<title>([^<]*)<\/title>/)?.[1] ?? '');
  if (title.length < 10 || title.length > 60) errs.push(`title ${title.length} chars (10-60)`);
  let summary = `title ${title.length}`;
  if (info.redirect && !info.noindex) errs.push('redirect page without robots noindex');
  if (!info.indexable && !info.noindex && !info.redirect) errs.push('no canonical and not noindex');
  // S-04: the 404 page answers at any URL, so it must never be indexed (it is exempt from canonical / hreflang).
  if (rel === '404.html' && (!info.noindex || info.indexable)) errs.push('404 page must be noindex without a canonical');
  if (info.indexable) {
    const desc = meta(html, 'description') ?? '';
    if (desc.length < 50 || desc.length > 160) errs.push(`description ${desc.length} chars (50-160)`);
    const c = info.canonical;
    if (!c.startsWith(`${SITE}/`) || /\.html$|[?#]/.test(c)) errs.push(`canonical ${c} not an absolute ${SITE} URL without .html`);
    else if (fileFor(new URL(c).pathname) !== file) errs.push(`canonical ${c} does not point at this file`);
    for (const k of ['og:type', 'og:title', 'og:description', 'og:image', 'og:url', 'twitter:card']) if (!meta(html, k)) errs.push(`${k} missing`);
    if (meta(html, 'og:url') && meta(html, 'og:url') !== c) errs.push('og:url differs from canonical');
    const h1 = (html.match(/<h1[\s>]/g) ?? []).length;
    if (h1 !== 1) errs.push(`${h1} <h1> (need exactly 1)`);
    const lds = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    if (!lds.length) errs.push('no JSON-LD');
    for (const m of lds) {
      try {
        if (!JSON.parse(m[1])['@context']) errs.push('JSON-LD without @context');
      } catch (e) {
        errs.push(`JSON-LD does not parse: ${e.message}`);
      }
    }
    if (info.alternates.length) {
      if (!info.alternates.some((a) => a.lang === 'x-default')) errs.push('hreflang without x-default');
      if (!info.alternates.some((a) => a.href === c)) errs.push('hreflang set does not include this page');
      for (const a of info.alternates) {
        const f = a.href.startsWith(`${SITE}/`) ? fileFor(new URL(a.href).pathname) : null;
        if (!f) errs.push(`hreflang ${a.lang} -> ${a.href} not built`);
        else if (!infoOf.get(f).alternates.some((b) => b.href === c)) errs.push(`hreflang ${a.lang} -> ${a.href} does not link back`);
        else if (a.lang !== 'x-default' && pages.get(f).match(/<html[^>]*\slang="([^"]*)"/)?.[1] !== a.lang) errs.push(`hreflang ${a.lang} -> ${a.href} whose <html lang> differs`);
        if (a.lang === 'x-default' && infoOf.get(f) && !infoOf.get(f).alternates.some((b) => b.href === a.href && b.lang !== 'x-default')) errs.push('x-default is not one of the language versions');
      }
    }
    const posix = rel.split(path.sep).join('/');
    const topic = TOPIC.test(posix);
    const cjk = /^(zh|ja|ko)/.test(lang ?? '');
    if (topic) {
      const [tMax, dMax] = cjk ? [32, 110] : [60, 155];
      if ([...title].length > tMax) errs.push(`title ${[...title].length} chars (topic page max ${tMax})`);
      if ([...desc].length > dMax) errs.push(`description ${[...desc].length} chars (topic page max ${dMax})`);
    }
    // S-05: English snippets must not carry CJK full-width punctuation (catalog names once leaked "（，）" into them).
    if ((lang ?? '').startsWith('en')) {
      const h1Text = decode((html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? '').replace(/<[^>]+>/g, ''));
      for (const [k, v] of [['title', title], ['description', desc], ['h1', h1Text]]) if (FULLWIDTH.test(v)) errs.push(`${k} has full-width punctuation: ${v.match(FULLWIDTH)[0]}`);
    }
    // The URL suffix names the language (S-02 / S-03): /x.zh must be zh-*, an unsuffixed page English.
    const want = posix.match(/\.(zh|ja|ko)\.html$/)?.[1] ?? 'en';
    if (!(lang ?? '').startsWith(want)) errs.push(`<html lang="${lang}"> but the address is ${want}`);
    if (titles.has(title)) errs.push(`title duplicates ${titles.get(title)}`);
    else titles.set(title, posix);
    const min = topic ? TOPIC_TEXT : (MIN_TEXT[rel] ?? 0);
    const text = visibleText(html).length;
    if (text < min) errs.push(`no-JS text ${text} chars (< ${min})`);
    summary += ` · desc ${desc.length} · h1 ${h1} · ld ${lds.length} · hreflang ${info.alternates.length} · text ${text}`;
  } else summary += info.redirect ? ' · redirect, noindex' : info.noindex ? ' · noindex' : ' · no canonical';
  // Internal links must resolve to a built file (queries and fragments are app state, not separate pages).
  const dead = new Set();
  for (const m of html.matchAll(/<a\b[^>]*\shref="([^"]*)"/g)) {
    const href = decode(m[1]);
    if (/^(#|mailto:|tel:|javascript:)/.test(href)) continue;
    const u = new URL(href, `${SITE}/${rel.split(path.sep).join('/')}`);
    if (u.origin !== new URL(SITE).origin) continue;
    if (!fileFor(u.pathname)) dead.add(href);
  }
  if (dead.size) errs.push(`dead links: ${[...dead].slice(0, 5).join(' ')}`);
  console.log(`${errs.length ? 'FAIL' : 'PASS'} ${rel.padEnd(20)} ${summary}${errs.length ? `\n     - ${errs.join('\n     - ')}` : ''}`);
  bad += errs.length;
}

// Sitemap: exactly the indexable pages, no noindex / redirect pages; robots keeps /embed out and names the sitemap.
const smErr = [];
const sm = fs.existsSync(path.join(dist, 'sitemap.xml')) ? fs.readFileSync(path.join(dist, 'sitemap.xml'), 'utf8') : '';
if (!sm) smErr.push('sitemap.xml missing');
const locs = [...sm.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => decode(m[1]));
for (const l of locs) {
  const f = l.startsWith(`${SITE}/`) ? fileFor(new URL(l).pathname) : null;
  if (!f) smErr.push(`sitemap ${l}: no built page`);
  else if (!infoOf.get(f).indexable) smErr.push(`sitemap ${l}: page is not indexable (noindex, redirect or no canonical)`);
}
for (const [f, i] of infoOf) if (i.indexable && !locs.includes(i.canonical)) smErr.push(`${path.relative(dist, f)} missing from sitemap`);
const robots = fs.existsSync(path.join(dist, 'robots.txt')) ? fs.readFileSync(path.join(dist, 'robots.txt'), 'utf8') : '';
if (!/^Disallow: \/embed$/m.test(robots)) smErr.push('robots.txt lacks Disallow: /embed');
if (!robots.includes(`Sitemap: ${SITE}/sitemap.xml`)) smErr.push('robots.txt lacks the Sitemap line');
console.log(`${smErr.length ? 'FAIL' : 'PASS'} sitemap.xml          ${locs.length} URLs${smErr.length ? `\n     - ${smErr.join('\n     - ')}` : ''}`);
bad += smErr.length;

// S-05: llms.txt exists and every page it links to is in the sitemap (other .txt / .xml links are files, not pages).
const llErr = [];
const llPath = path.join(dist, 'llms.txt');
const ll = fs.existsSync(llPath) ? fs.readFileSync(llPath, 'utf8') : '';
if (!ll) llErr.push('llms.txt missing');
else if (!/^# \S/.test(ll) || !/^> \S/m.test(ll)) llErr.push('llms.txt lacks the "# name" / "> summary" header');
if (!fs.existsSync(path.join(dist, 'llms-full.txt'))) llErr.push('llms-full.txt missing');
const llLinks = [...ll.matchAll(/\]\((https?:[^)\s]+)\)/g)].map((m) => m[1]);
for (const l of llLinks) {
  if (!l.startsWith(`${SITE}/`)) llErr.push(`llms.txt links off-site: ${l}`);
  else if (/\.(txt|xml)$/.test(l)) {
    if (!fs.existsSync(path.join(dist, new URL(l).pathname))) llErr.push(`llms.txt links a missing file: ${l}`);
  } else if (!locs.includes(l)) llErr.push(`llms.txt link not in sitemap: ${l}`);
}
console.log(`${llErr.length ? 'FAIL' : 'PASS'} llms.txt             ${llLinks.length} links${llErr.length ? `\n     - ${llErr.join('\n     - ')}` : ''}`);
bad += llErr.length;

console.log(`[seo_audit] ${pages.size} pages, ${bad} violation(s)`);
process.exit(bad ? 2 : 0);
