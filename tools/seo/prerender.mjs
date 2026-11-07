// PLAN S-01 / S-02: build-time first screen and SEO head tags for home, select (one file per language) and the lab.
// Runs after `vite build`: rewrites web/dist/{index,select,app}.html, writes index.zh.html ... select.ko.html (copy.json).

// Home and select render from the real React components (react-dom/server via Vite's SSR loader). Home hydrates them
// when the visitor's language matches (S-04, web/src/ui/mount.ts); select keeps createRoot (its phone layout differs).

// The lab cannot render outside a browser (wasm, three.js), so it gets a short static block from copy.json instead.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { esc, SITE } from '../static_shell.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const web = path.join(root, 'web');
const dist = process.argv[2] ? path.resolve(process.argv[2]) : path.join(web, 'dist');
const COPY = JSON.parse(fs.readFileSync(path.join(root, 'tools/seo/copy.json'), 'utf8'));
const copy = COPY.en;
const req = createRequire(path.join(web, 'package.json'));
const { createServer } = await import(pathToFileURL(req.resolve('vite')).href);
const React = req('react');
const { renderToString } = req('react-dom/server');

// Home and select have one address per language (suffix scheme, DECISIONS 2026-10-22 F-12b); the lab keeps one URL.
const LOCS = ['en', 'zh', 'ja', 'ko'];
const HTML_LANG = { en: 'en', zh: 'zh-CN', ja: 'ja', ko: 'ko' };
const fileBase = (base, loc) => (loc === 'en' ? base : `${base}.${loc}`);

/** Canonical URL of a page file (index, select.zh, ...): no .html, English home is "/" (DESIGN_V2 §13). */
const canonical = (name) => `${SITE}/${name === 'index' ? '' : name}`;

// Home cards fill their previews imperatively (cards.ts pulls in wasm / three.js views); the effect never runs on the server.
const stubCards = {
  name: 'tb-seo-stub-cards',
  enforce: 'pre',
  resolveId: (id, importer) => (id === './cards' && importer?.endsWith('/home/App.tsx') ? '\0tb-cards' : null),
  load: (id) => (id === '\0tb-cards' ? 'export const showcase = () => {};\nexport const startLive = () => () => {};' : null),
};

/** SSR loader for one locale. Strings and copy.json lookups resolve at module load, so each locale gets its own module
 *  graph with the language set before any page module evaluates (moduleGraph.invalidateAll left stale i18n instances). */
async function ssrServer(loc) {
  const vite = await createServer({
    root: web,
    configFile: path.join(web, 'vite.config.ts'),
    logLevel: 'error',
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] },
    ssr: { external: true },
    plugins: [stubCards],
  });
  const i18n = await vite.ssrLoadModule('/src/i18n/index.ts');
  await i18n.prerenderLocale(loc);
  // main.tsx sets document.title through t(); a different translation would swap the title right after load.
  for (const base of ['index', 'select'])
    if (i18n.t(copy.pages[base].title) !== COPY[loc].pages[base].title) throw new Error(`${loc} ${base}: title in web/src/i18n/${loc}/site.ts differs from tools/seo/copy.json`);
  return vite;
}

async function renderReact(vite, entry, url, loc) {
  const { App } = await vite.ssrLoadModule(entry);
  // Minimal browser globals read during render (theme toggle, advisor URL state); light theme, no query.
  globalThis.location = new URL(url);
  globalThis.document = { documentElement: { dataset: { theme: 'light' }, lang: HTML_LANG[loc] }, querySelector: () => null };
  try {
    return renderToString(React.createElement(App));
  } finally {
    delete globalThis.location;
    delete globalThis.document;
  }
}

function labBlock() {
  const a = copy.pages.app;
  const links = a.links.map(([href, text]) => `<li><a href="${esc(href)}">${esc(text)}</a></li>`).join('');
  // Hidden for scripted visitors (see hideScript), so plain inline styles are enough for no-JS readers.
  return `<main style="max-width:760px;margin:0 auto;padding:40px 24px;font-size:14px;line-height:1.6"><p><a href="./">TryBoard</a></p><h1 style="font-size:28px;font-weight:600">${esc(a.h1)}</h1>${a.intro.map((p) => `<p>${esc(p)}</p>`).join('')}<ul>${links}</ul></main>`;
}

function jsonLd(base, loc) {
  const c = COPY[loc];
  const p = c.pages[base];
  const url = canonical(fileBase(base, loc));
  if (base !== 'index') {
    return {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'TryBoard', item: canonical(fileBase('index', loc)) },
        { '@type': 'ListItem', position: 2, name: p.crumb, item: url },
      ],
    };
  }
  // Only facts visible on the page: no ratings, review counts or invented prices (DECISIONS 2026-11-06).
  const org = { '@type': 'Organization', '@id': `${SITE}/#org`, name: 'TryBoard', url: `${SITE}/`, logo: `${SITE}/favicon.svg` };
  return {
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'WebSite', '@id': `${SITE}/#website`, name: 'TryBoard', url: `${SITE}/`, inLanguage: HTML_LANG[loc], publisher: { '@id': org['@id'] } },
      org,
      {
        '@type': 'SoftwareApplication',
        name: 'TryBoard',
        url,
        description: p.description,
        inLanguage: HTML_LANG[loc],
        applicationCategory: 'DeveloperApplication',
        operatingSystem: 'Any (runs in a web browser)',
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        publisher: { '@id': org['@id'] },
      },
      {
        '@type': 'FAQPage',
        inLanguage: HTML_LANG[loc],
        mainEntity: c.home.faq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
      },
    ],
  };
}

/** Replace a tag matched by `re`, or insert `tag` before </head>. */
function upsert(html, re, tag) {
  return re.test(html) ? html.replace(re, tag) : html.replace('</head>', `  ${tag}\n  </head>`);
}

// Prerendered children sit in a display:contents wrapper so the layout is unchanged. They stay hidden for scripted
// visitors whose language is not English (React swaps in the translation) and on the lab (React swaps in the bench).
const hideScript = (always) =>
  always
    ? `<script>document.documentElement.setAttribute('data-pr-hide','')</script>`
    : `<script>(function(){var L=['en','zh','ja','ko'],l=null;try{l=new URLSearchParams(location.search).get('lang')}catch(e){}if(L.indexOf(l)<0){l=null;try{l=localStorage.getItem('tb-lang')}catch(e){}}if(L.indexOf(l)<0){l='en';for(var n=navigator.languages||[navigator.language],i=0;i<n.length;i++){var p=(n[i]||'').toLowerCase().split('-')[0];if(L.indexOf(p)>=0){l=p;break}}}if(l!=='en')document.documentElement.setAttribute('data-pr-hide','')})()</script>`;

/** Home only (PLAN S-04): start the app after the first paint. main.tsx hydrates the prerendered markup, so the text painted
 *  from HTML + CSS stays the LCP element; the module preloads are added at the same moment so imports still load in parallel. */
function deferEntry(html) {
  const entry = html.match(/<script type="module" crossorigin src="([^"]+)"><\/script>/);
  if (!entry) throw new Error('module entry script not found');
  const pre = [...html.matchAll(/\s*<link rel="modulepreload" crossorigin href="([^"]+)">/g)];
  for (const m of pre) html = html.replace(m[0], '');
  // R-20's dictionary preload (vite.config.ts dictPreload) moves along with them.
  const dict = html.match(/<script>(\(function\(\)\{try\{var m=.*?)<\/script>/);
  if (dict) html = html.replace(dict[0], '');
  // rAF + task = after the first frame; the timeout covers background tabs, where rAF does not fire.
  const js = `(function(){var d=0;function go(){if(d)return;d=1;${dict ? dict[1] + ';' : ''}${JSON.stringify(pre.map((m) => m[1]))}.forEach(function(h){var l=document.createElement('link');l.rel='modulepreload';l.crossOrigin='';l.href=h;document.head.appendChild(l)});import(${JSON.stringify(entry[1])})}requestAnimationFrame(function(){setTimeout(go)});setTimeout(go,1000)})()`;
  return html.replace(entry[0], `<script>${js}</script>`);
}

/** hreflang set shared by every language version of a page: each version, plus x-default on English. */
const alternates = (base) =>
  [...LOCS.map((l) => [HTML_LANG[l], canonical(fileBase(base, l))]), ['x-default', canonical(base)]]
    .map(([h, u]) => `<link rel="alternate" hreflang="${h}" href="${u}" />`)
    .join('\n    ');

/** Write dist/<base>[.<loc>].html from the built <base>.html (`template`, read before any rewrite). */
function rewrite(base, body, template, loc = 'en') {
  const name = fileBase(base, loc);
  const file = path.join(dist, `${name}.html`);
  let html = template;
  const p = COPY[loc].pages[base];
  const url = canonical(name);
  if (!html.includes('<div id="root"></div>')) throw new Error(`${base}.html: empty #root not found (already prerendered?)`);
  html = html.replace('<div id="root"></div>', `<div id="root"><div data-pr style="display:contents">${body}</div></div>`);
  html = html.replace(/(<html[^>]*\slang=")[^"]*"/, `$1${HTML_LANG[loc]}"`);
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${esc(p.title)}</title>`);
  html = upsert(html, /<meta name="description"[^>]*>/, `<meta name="description" content="${esc(p.description)}" />`);
  html = upsert(html, /<meta property="og:title"[^>]*>/, `<meta property="og:title" content="${esc(p.title)}" />`);
  html = upsert(html, /<meta property="og:description"[^>]*>/, `<meta property="og:description" content="${esc(p.description)}" />`);
  html = upsert(html, /<meta property="og:url"[^>]*>/, `<meta property="og:url" content="${url}" />`);
  html = upsert(html, /<link rel="canonical"[^>]*>/, `<link rel="canonical" href="${url}" />`);
  const ld = JSON.stringify(jsonLd(base, loc)).replace(/</g, '\\u003c');
  // A localized address always mounts its own language (detectLocale), so only the English pages may need hiding.
  const hide = loc === 'en' ? `<style>html[data-pr-hide] #root>[data-pr]{visibility:hidden}</style>\n    ${hideScript(base === 'app')}\n    ` : '';
  const alt = base === 'app' ? '' : `${alternates(base)}\n    `;
  html = html.replace('</head>', `  ${alt}${hide}<script type="application/ld+json">${ld}</script>\n  </head>`);
  if (base === 'index') html = deferEntry(html);
  fs.writeFileSync(file, html);
  const text = body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  console.log(`[prerender] ${name}.html: ${body.length} bytes markup, ${text.length} chars text`);
}

const tpl = (base) => fs.readFileSync(path.join(dist, `${base}.html`), 'utf8');
const pages = { index: [tpl('index'), '/src/home/App.tsx'], select: [tpl('select'), '/src/advisor/App.tsx'] };
for (const loc of LOCS) {
  const vite = await ssrServer(loc);
  try {
    for (const [base, [template, entry]] of Object.entries(pages)) rewrite(base, await renderReact(vite, entry, canonical(fileBase(base, loc)), loc), template, loc);
  } finally {
    await vite.close();
  }
}
rewrite('app', labBlock(), tpl('app'));

// S-04: Pages serves 404.html at whatever path was asked for, so Vite's relative asset URLs must become root-absolute.
const nf = path.join(dist, '404.html');
if (fs.existsSync(nf)) fs.writeFileSync(nf, fs.readFileSync(nf, 'utf8').replace(/(href|src)="\.\/(?!\/)/g, '$1="/'));
