// PLAN S-01: build-time first screen for the indexable React pages (home, select, lab) plus their SEO head tags.
// Runs after `vite build`; rewrites web/dist/{index,select,app}.html in place. Copy lives in tools/seo/copy.json.
//
// Home and select are rendered from the real React components (react-dom/server through Vite's SSR loader), so the
// static markup equals React's first render. The client keeps createRoot, which replaces the prerendered children:
// hydrateRoot would report mismatches for dark-theme or non-English visitors (theme icon, translated text).
// The lab cannot render outside a browser (wasm, three.js), so it gets a short static block from copy.json instead.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { esc, SITE } from '../static_shell.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const web = path.join(root, 'web');
const dist = process.argv[2] ? path.resolve(process.argv[2]) : path.join(web, 'dist');
const copy = JSON.parse(fs.readFileSync(path.join(root, 'tools/seo/copy.json'), 'utf8')).en;
const req = createRequire(path.join(web, 'package.json'));
const { createServer } = await import(pathToFileURL(req.resolve('vite')).href);
const React = req('react');
const { renderToString } = req('react-dom/server');

/** Canonical URL of a page file: no .html, home is "/" (DESIGN_V2 §13). */
const canonical = (base) => `${SITE}/${base === 'index' ? '' : base}`;

// Home cards fill their previews imperatively (cards.ts pulls in wasm / three.js views); the effect never runs on the server.
const stubCards = {
  name: 'tb-seo-stub-cards',
  enforce: 'pre',
  resolveId: (id, importer) => (id === './cards' && importer?.endsWith('/home/App.tsx') ? '\0tb-cards' : null),
  load: (id) => (id === '\0tb-cards' ? 'export const showcase = () => {};\nexport const startLive = () => () => {};' : null),
};

async function renderReact(vite, entry, url) {
  const { App } = await vite.ssrLoadModule(entry);
  // Minimal browser globals read during render (theme toggle, advisor URL state); light theme, English, no query.
  globalThis.location = new URL(url);
  globalThis.document = { documentElement: { dataset: { theme: 'light' }, lang: 'en' }, querySelector: () => null };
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

function jsonLd(base) {
  const p = copy.pages[base];
  const url = canonical(base);
  if (base !== 'index') {
    return {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'TryBoard', item: `${SITE}/` },
        { '@type': 'ListItem', position: 2, name: p.crumb, item: url },
      ],
    };
  }
  // Only facts visible on the page: no ratings, review counts or invented prices (DECISIONS 2026-11-06).
  const org = { '@type': 'Organization', '@id': `${SITE}/#org`, name: 'TryBoard', url: `${SITE}/`, logo: `${SITE}/favicon.svg` };
  return {
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'WebSite', '@id': `${SITE}/#website`, name: 'TryBoard', url: `${SITE}/`, inLanguage: 'en', publisher: { '@id': org['@id'] } },
      org,
      {
        '@type': 'SoftwareApplication',
        name: 'TryBoard',
        url: `${SITE}/`,
        description: p.description,
        applicationCategory: 'DeveloperApplication',
        operatingSystem: 'Any (runs in a web browser)',
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        publisher: { '@id': org['@id'] },
      },
      {
        '@type': 'FAQPage',
        mainEntity: copy.home.faq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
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

function rewrite(base, body) {
  const file = path.join(dist, `${base}.html`);
  let html = fs.readFileSync(file, 'utf8');
  const p = copy.pages[base];
  const url = canonical(base);
  if (!html.includes('<div id="root"></div>')) throw new Error(`${base}.html: empty #root not found (already prerendered?)`);
  html = html.replace('<div id="root"></div>', `<div id="root"><div data-pr style="display:contents">${body}</div></div>`);
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${esc(p.title)}</title>`);
  html = upsert(html, /<meta name="description"[^>]*>/, `<meta name="description" content="${esc(p.description)}" />`);
  html = upsert(html, /<meta property="og:title"[^>]*>/, `<meta property="og:title" content="${esc(p.title)}" />`);
  html = upsert(html, /<meta property="og:description"[^>]*>/, `<meta property="og:description" content="${esc(p.description)}" />`);
  html = upsert(html, /<meta property="og:url"[^>]*>/, `<meta property="og:url" content="${url}" />`);
  html = upsert(html, /<link rel="canonical"[^>]*>/, `<link rel="canonical" href="${url}" />`);
  const ld = JSON.stringify(jsonLd(base)).replace(/</g, '\\u003c');
  const head = `<style>html[data-pr-hide] #root>[data-pr]{visibility:hidden}</style>\n    ${hideScript(base === 'app')}\n    <script type="application/ld+json">${ld}</script>`;
  html = html.replace('</head>', `  ${head}\n  </head>`);
  fs.writeFileSync(file, html);
  const text = body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  console.log(`[prerender] ${base}.html: ${body.length} bytes markup, ${text.length} chars text`);
}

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
try {
  rewrite('index', await renderReact(vite, '/src/home/App.tsx', `${SITE}/`));
  rewrite('select', await renderReact(vite, '/src/advisor/App.tsx', `${SITE}/select`));
  rewrite('app', labBlock());
} finally {
  await vite.close();
}
