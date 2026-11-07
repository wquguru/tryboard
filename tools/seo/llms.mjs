// PLAN S-05: /llms.txt (llmstxt.org) and /llms-full.txt for AI search, built from the pages already in dist,
// so every fact has one source (copy.json, topics.json, the catalog). Run after sitemap.mjs. Usage: node tools/seo/llms.mjs [dist]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITE } from '../static_shell.mjs';
import { pageInfo } from './sitemap.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dist = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'web/dist');
const COPY = JSON.parse(fs.readFileSync(path.join(root, 'tools/seo/copy.json'), 'utf8')).en;
const TOPICS = JSON.parse(fs.readFileSync(path.join(root, 'tools/seo/topics.json'), 'utf8')).en;

const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const read = (rel) => fs.readFileSync(path.join(dist, rel), 'utf8');
const brandless = (t) => t.replace(/\s*[|·]\s*TryBoard$/, '');
/** Title (without the brand), description and canonical URL of a built page. */
function page(rel) {
  const html = read(rel);
  const info = pageInfo(html);
  if (!info.indexable) throw new Error(`[llms] ${rel} is not indexable`);
  return {
    url: info.canonical,
    title: brandless(decode(html.match(/<title>([^<]*)<\/title>/)?.[1] ?? '')),
    desc: decode(html.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? ''),
    html,
  };
}
const link = (p, text = p.title) => `- [${text}](${p.url}): ${p.desc}`;
const list = (dir) => fs.readdirSync(path.join(dist, dir)).filter((f) => /^[^.]+\.html$/.test(f)).sort().map((f) => `${dir}/${f}`);

const projects = list('projects');
const chips = ['chips/esp32-c3.html', 'chips/esp32-s3.html', 'chips/esp32.html'];
const LANGS = [['zh', '简体中文'], ['ja', '日本語'], ['ko', '한국어']];
const home = COPY.home;
const llms = [
  '# TryBoard',
  '',
  `> ${TOPICS.llms.summary}`,
  '',
  home.lede,
  '',
  ...home.chips.map((c) => `- ${c.name} (${c.core}): ${c.text}`),
  ...TOPICS.llms.facts.map((i) => `- ${home.faq[i].a}`),
  '',
  '## Main pages',
  '',
  link(page('index.html'), 'Home'),
  link(page('app.html'), 'Lab'),
  link(page('select.html'), 'Board advisor'),
  link(page('projects.html'), 'Projects'),
  link(page('chips.html'), 'Chips'),
  link(page('changelog.html'), 'Changelog'),
  '',
  '## Projects',
  '',
  ...projects.map((r) => link(page(r))),
  '',
  '## Chips',
  '',
  ...chips.map((r) => link(page(r))),
  '',
  '## Other languages',
  '',
  ...LANGS.flatMap(([l, name]) => ['index', 'select', 'projects', 'chips'].map((b) => `- [${name}: ${page(`${b}.${l}.html`).title}](${page(`${b}.${l}.html`).url})`)),
  '',
  '## Optional',
  '',
  `- [Full text of the project and chip pages](${SITE}/llms-full.txt): wiring, parts, what the simulation proves and FAQ for every English project and chip page`,
  `- [Sitemap](${SITE}/sitemap.xml): every indexable page in English, Chinese, Japanese and Korean`,
  '',
];

/** Plain-text body of a topic page's <main>: headings, paragraphs, list items and table rows. */
function mainText(html) {
  const m = html.match(/<main\b[\s\S]*?<\/main>/)?.[0] ?? '';
  const md = m
    .replace(/<(script|style|nav)\b[\s\S]*?<\/\1>/g, '')
    .replace(/<a id="openLab"[\s\S]*?<\/div>/, '')
    .replace(/<h1[^>]*>/g, '\n# ')
    .replace(/<h2[^>]*>/g, '\n\n## ')
    .replace(/<h3[^>]*>/g, '\n### ')
    .replace(/<summary[^>]*>/g, '\n\nQ: ')
    .replace(/<\/summary>\s*<p[^>]*>/g, '\nA: ')
    .replace(/<(li|tr)\b[^>]*>/g, '\n- ')
    .replace(/<\/t[dh]>\s*<t[dh][^>]*>/g, ' | ')
    .replace(/<\/span>\s*<span[^>]*>/g, ' · ')
    .replace(/<(p|ul|ol|table|div)\b[^>]*>/g, '\n')
    .replace(/<[^>]+>/g, '');
  return decode(md)
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
const full = [`# TryBoard: project and chip pages`, '', `> ${TOPICS.llms.summary}`, ''];
for (const r of ['projects.html', ...projects, 'chips.html', ...chips]) {
  const p = page(r);
  full.push('---', '', `Source: ${p.url}`, '', mainText(p.html), '');
}

fs.writeFileSync(path.join(dist, 'llms.txt'), llms.join('\n'));
fs.writeFileSync(path.join(dist, 'llms-full.txt'), full.join('\n'));
console.log(`[llms] llms.txt ${llms.join('\n').length} chars, llms-full.txt ${full.join('\n').length} chars (${projects.length + chips.length + 2} pages)`);
