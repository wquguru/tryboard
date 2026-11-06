// PLAN S-01: sitemap.xml + robots.txt from the built pages, so a new indexable page needs no list edit.
// A page is listed when it has a canonical link, no robots noindex and no script / meta-refresh redirect; its hreflang
// alternates are copied in. lastmod = newest git commit of the page's sources. Usage: node tools/seo/sitemap.mjs [dist]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SITE } from '../static_shell.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dist = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'web/dist');

// Sources whose commits change what a page shows (default: web/<base>.html); generated pages list their inputs.
const SOURCES = {
  index: ['web/index.html', 'web/src/home', 'web/src/app/works.ts', 'tools/seo/copy.json'],
  select: ['web/select.html', 'web/src/advisor', 'web/src/catalog', 'tools/seo/copy.json'],
  app: ['web/app.html', 'web/src/app', 'tools/seo/copy.json'],
  changelog: ['web/changelog.yaml', 'tools/gen_changelog.mjs', 'tools/static_shell.mjs'],
  licenses: ['tools/gen_licenses.mjs', 'web/package-lock.json', 'tools/static_shell.mjs'],
};
const today = new Date().toISOString().slice(0, 10);
const gitDay = (files) => {
  try {
    return execFileSync('git', ['log', '-1', '--format=%cs', '--', ...files], { cwd: root, encoding: 'utf8' }).trim() || today;
  } catch {
    return today;
  }
};

const attr = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
const x = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** Indexability facts of one built page (shared with seo_audit.mjs). */
export function pageInfo(html) {
  const robots = html.match(/<meta name="robots" content="([^"]*)"/)?.[1] ?? '';
  const redirect = /http-equiv="refresh"/.test(html);
  const canonical = attr(html.match(/<link rel="canonical"[^>]*>/)?.[0] ?? '', 'href');
  const alternates = [...html.matchAll(/<link rel="alternate" hreflang="[^"]*"[^>]*>/g)].map((m) => ({ lang: attr(m[0], 'hreflang'), href: attr(m[0], 'href') }));
  return { noindex: /noindex/.test(robots), redirect, canonical, alternates, indexable: !!canonical && !/noindex/.test(robots) && !redirect };
}

export function buildSitemap(dir = dist) {
  const rows = [];
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.html')).sort()) {
    const info = pageInfo(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (!info.indexable) continue;
    const base = f.replace(/\.html$/, '').replace(/\.(zh|ja|ko)$/, '');
    const alts = info.alternates.map((a) => `<xhtml:link rel="alternate" hreflang="${a.lang}" href="${x(a.href)}"/>`).join('');
    rows.push({ loc: info.canonical, row: `  <url><loc>${x(info.canonical)}</loc><lastmod>${gitDay(SOURCES[base] ?? [`web/${base}.html`])}</lastmod>${alts}</url>` });
  }
  rows.sort((a, b) => a.loc.localeCompare(b.loc));
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${rows.map((r) => r.row).join('\n')}\n</urlset>\n`;
  const robots = `User-agent: *\nAllow: /\nDisallow: /embed\n\nSitemap: ${SITE}/sitemap.xml\n`;
  fs.writeFileSync(path.join(dir, 'sitemap.xml'), xml);
  fs.writeFileSync(path.join(dir, 'robots.txt'), robots);
  return rows.map((r) => r.loc);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const locs = buildSitemap();
  console.log(`[sitemap] ${locs.length} URLs: ${locs.map((l) => l.slice(SITE.length) || '/').join(' ')}`);
}
