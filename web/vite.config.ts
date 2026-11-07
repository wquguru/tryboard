import { defineConfig, type Plugin } from 'vite';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Static pages generated at build time, one file per locale (F-12b: licenses.html, licenses.zh.html, ...; not in git), only those present.
const staticPages = (base: string) =>
  Object.fromEntries(['', '.zh', '.ja', '.ko'].map((s) => [base + s.replace('.', '-'), `${base}${s}.html`]).filter(([, f]) => existsSync(new URL(`./${f}`, import.meta.url))));
// licenses*.html come from tools/gen_licenses.mjs; changelog*.html from tools/gen_changelog.mjs (web/changelog.yaml, F-12)
const licenses = staticPages('licenses');
const changelog = staticPages('changelog');
// S-03 project / chip pages from tools/seo/topics.mjs: the two indexes plus every file in web/projects and web/chips
const topicDir = (d: string) => {
  const dir = fileURLToPath(new URL(`./${d}`, import.meta.url));
  return existsSync(dir) ? Object.fromEntries(readdirSync(dir).filter((f) => f.endsWith('.html')).map((f) => [`${d}-${f.slice(0, -5).replace('.', '-')}`, `${d}/${f}`])) : {};
};
const topics = { ...staticPages('projects'), ...staticPages('chips'), ...topicDir('projects'), ...topicDir('chips') };
// S-04: 404.html (same generator) makes Pages answer unknown paths with a real 404 instead of the SPA fallback
if (existsSync(new URL('./404.html', import.meta.url))) Object.assign(topics, { 'not-found': '404.html' });
// /changelog.zh has a dot, so the dev / preview servers' extensionless -> .html fallback skips it; Pages serves it like /changelog.
// index / select locale copies (S-02) exist only in dist, so dev serves the English entry and the page reads the suffix itself.
const LOCALE_PAGE = /^(\/(licenses|changelog|index|select|projects|chips|(?:projects|chips)\/[\w-]+)\.(?:zh|ja|ko))(\.html)?(\?.*)?$/;
function localePages(): Plugin {
  const rewrite = (dev: boolean) => (req: { url?: string }, _res: unknown, next: () => void) => {
    const m = LOCALE_PAGE.exec(req.url ?? '');
    if (m && dev && (m[2] === 'index' || m[2] === 'select')) req.url = `/${m[2]}.html${m[4] ?? ''}`;
    else if (m && !m[3]) req.url = `${m[1]}.html${m[4] ?? ''}`;
    next();
  };
  return { name: 'tb-locale-pages', configureServer: (s) => void s.middlewares.use(rewrite(true)), configurePreviewServer: (s) => void s.middlewares.use(rewrite(false)) };
}
const DICT = /\/i18n\/(zh|ja|ko)\/(\w+)\.ts$/;
// Dictionary chunks are named i18n-<locale>-<group> so perf.mjs and the HTML preload can find them (R-20).
const chunkFileNames = (c: { facadeModuleId: string | null }) => {
  const m = DICT.exec(c.facadeModuleId ?? '');
  return m ? `assets/i18n-${m[1]}-${m[2]}-[hash].js` : 'assets/[name]-[hash].js';
};

/** External 3D models (P1-09): glb, SOURCES.md and LICENSE in assets/models/<name>/ ship as is to models/<name>/; dev reads assets.
 *  CC BY-SA models are downloadable with licence and source (LICENSING.md row 1); the original STEP (src/) is not shipped. */
function models(): Plugin {
  const dir = fileURLToPath(new URL('../assets/models', import.meta.url));
  const PUBLISH = /^(.+\.glb|SOURCES\.md|LICENSE(\.md)?)$/;
  const files = () =>
    existsSync(dir)
      ? readdirSync(dir, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .flatMap((d) => readdirSync(path.join(dir, d.name)).filter((f) => PUBLISH.test(f)).map((f) => `${d.name}/${f}`))
      : [];
  const type = (f: string) => (f.endsWith('.glb') ? 'model/gltf-binary' : 'text/plain; charset=utf-8');
  return {
    name: 'tb-models',
    configureServer(server) {
      server.middlewares.use('/models', (req, res, next) => {
        const rel = decodeURIComponent((req.url ?? '').split('?')[0]).replace(/^\/+/, '');
        if (!files().includes(rel)) return next();
        res.setHeader('Content-Type', type(rel));
        res.end(readFileSync(path.join(dir, rel)));
      });
    },
    generateBundle() {
      for (const f of files()) this.emitFile({ type: 'asset', fileName: `models/${f}`, source: readFileSync(path.join(dir, f)) });
    },
  };
}

/** R-20: preload this page's dictionary groups for the visitor's locale from the HTML, so they download alongside the entry
 *  instead of after it. The locale pick mirrors detectLocale() in src/i18n/index.ts; dev has no bundle and skips this. */
function dictPreload(): Plugin {
  return {
    name: 'tb-dict-preload',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const groups = html.match(/<html[^>]*\sdata-i18n="([^"]*)"/)?.[1];
        if (!ctx.bundle || !groups) return html;
        const map: Record<string, Record<string, string>> = {};
        for (const f of Object.keys(ctx.bundle)) {
          const m = f.match(/^assets\/i18n-(zh|ja|ko)-(\w+)-[^/]*\.js$/);
          if (m) (map[m[1]] ??= {})[m[2]] = `./${f}`;
        }
        const code = `(function(){try{var m=${JSON.stringify(map)},g=${JSON.stringify(groups.split(/\s+/))},u=/\\.(zh|ja|ko)(?:\\.html)?$/.exec(location.pathname),q=new URLSearchParams(location.search).get('lang'),l=u?u[1]:q==='en'||m[q]?q:null;if(!l)try{var s=localStorage.getItem('tb-lang');if(s==='en'||m[s])l=s}catch(e){}if(!l)for(var n=navigator.languages||[navigator.language],i=0;i<n.length&&!l;i++){var p=(n[i]||'').toLowerCase().split('-')[0];if(p==='en'||m[p])l=p}var d=m[l];if(d)g.forEach(function(k){if(!d[k])return;var e=document.createElement('link');e.rel='modulepreload';e.crossOrigin='';e.href=d[k];document.head.appendChild(e)})}catch(e){}})()`;
        return { html, tags: [{ tag: 'script', children: code, injectTo: 'head' }] };
      },
    },
  };
}

/** R-19: content hashes of wasm / ROM / firmware / fonts.css (tools/asset_hashes.py, run by build_web.sh) inlined into every page,
 *  so versioned URLs cost no extra request and a wasm-only change leaves JS chunk names alone. Missing file: plain URLs. */
function assetHashes(): Plugin {
  const file = fileURLToPath(new URL('./asset-hashes.json', import.meta.url));
  return {
    name: 'tb-asset-hashes',
    // post: after Vite rewrites the public link to ./fonts/fonts.css (../ from projects/, chips/) for base './'
    transformIndexHtml: { order: 'post', handler(html) {
      if (!existsSync(file)) return html;
      const map = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
      const css = map['fonts/fonts.css'];
      // S-04: preload the Latin text slice every page paints first, so the font swap lands before or near first paint (less CLS).
      const fonts = fileURLToPath(new URL('./public/fonts/', import.meta.url));
      const latin = existsSync(fonts) ? readdirSync(fonts).find((f) => /^tb-sans-sc-latin\.\w+\.woff2$/.test(f)) : undefined;
      const pre = (d: string) => (latin ? `\n    <link rel="preload" as="font" type="font/woff2" crossorigin href="${d}/fonts/${latin}" />` : '');
      return {
        html: css ? html.replace(/href="((?:\.\.?)?)\/fonts\/fonts\.css"( \/)?>/g, (m, d, end) => `href="${d}/fonts/fonts.css?v=${css}"${end ?? ''}>${pre(d)}`) : html,
        // 'head', not 'head-prepend': <meta charset> must stay within the first 1024 bytes (Lighthouse best practices).
        tags: [{ tag: 'script', children: `window.__TB_ASSETS__=${JSON.stringify(map)}`, injectTo: 'head' }],
      };
    } },
  };
}

export default defineConfig({
  base: './',
  worker: { format: 'es', rollupOptions: { output: { chunkFileNames } } },
  plugins: [react(), tailwindcss(), models(), dictPreload(), assetHashes(), localePages()],
  // Level definitions (firmware/levels.json) live outside web/, so the dev server must allow the parent directory.
  server: { fs: { allow: ['..'] } },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
    // Page files end in .html but site links have no suffix (/app -> app.html via Vite dev / preview and static hosting, DESIGN_V2 §7.2).
    // index.html is home; home / advisor / levels are old-URL redirect pages.
    rollupOptions: {
      input: { main: 'index.html', select: 'select.html', app: 'app.html', home: 'home.html', advisor: 'advisor.html', levels: 'levels.html', ...licenses, ...changelog, ...topics, embed: 'embed.html' },
      output: { chunkFileNames },
    },
  },
});
