// PLAN S-03: build-time project and chip pages (projects/<id>, chips/<id> and their indexes), one file per locale.
// Facts come from the catalog (templates, parts, works, levels.json); sentences live in topics.json, chip capabilities follow docs/STATUS.md.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { absUrl, esc, LOCS, page, SITE } from '../static_shell.mjs';
import { PROCURE_TEMPLATES } from '../../web/src/catalog/templates.ts';
import { getPart } from '../../web/src/catalog/parts.ts';
import { WORKS } from '../../web/src/app/works.ts';
import { LOCALES } from '../../web/src/i18n/index.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const WEB = join(ROOT, 'web');
const COPY = JSON.parse(readFileSync(join(ROOT, 'tools/seo/topics.json'), 'utf8'));
const LEVELS = Object.fromEntries(JSON.parse(readFileSync(join(ROOT, 'firmware/levels.json'), 'utf8')).map((l) => [l.id, l]));
const CJK = new Set(['zh', 'ja', 'ko']);
// Search snippet limits (S-03): CJK glyphs take about twice the width, so their caps are lower.
const LIMIT = (loc) => (CJK.has(loc) ? { title: 32, desc: 110 } : { title: 60, desc: 155 });
const len = (s) => [...s].length;

// UI dictionaries already translated for the app (catalog names, reasons, checkpoint text); reused instead of retranslating.
const DICT = { en: {} };
for (const l of LOCS.filter((l) => l !== 'en')) {
  DICT[l] = {};
  for (const f of readdirSync(join(WEB, 'src/i18n', l)).filter((f) => f.endsWith('.ts') && f !== 'index.ts')) {
    Object.assign(DICT[l], (await import(join(WEB, 'src/i18n', l, f))).default);
  }
}
const tr = (loc, s) => DICT[loc][s] ?? s;
const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
const sur = (loc) => (loc === 'en' ? '' : `.${loc}`);
const ld = (o) => `\n    <script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', ...o }).replace(/</g, '\\u003c')}</script>`;
const listOf = (C, xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(C.list.sep)}${C.list.last}${xs.at(-1)}`);
const stop = (C, s) => (/[.。!?！？]$/.test(s) ? s : s + C.list.period);
const faqLd = (faq) => ld({ '@type': 'FAQPage', mainEntity: faq.map(({ q, a }) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) });
// English titles use Title Case (S-05); only lowercase initials change, so ESP32-S3, BME280 or Wi-Fi stay intact.
const SMALL = new Set(['a', 'an', 'the', 'and', 'or', 'with', 'in', 'on', 'for', 'to', 'of', 'by', 'at', 'via']);
const titleCase = (s) => s.split(' ').map((w, i) => (i > 0 && SMALL.has(w) ? w : w.replace(/^[a-z]/, (c) => c.toUpperCase()))).join(' ');
// First candidate that fits the cap: a long, specific title or snippet where room allows, a shorter one otherwise.
const fit = (cands, max, what, min = 10) => {
  const ok = cands.find((c) => len(c) <= max && len(c) >= min);
  if (!ok) throw new Error(`[topics] no ${what} fits ${max} chars: ${cands.at(-1)}`);
  return ok;
};

const PASSIVE_KINDS = new Set(['cable', 'proto']);
const CHIP_SLUG ={ esp32c3: 'esp32-c3', esp32s3: 'esp32-s3', esp32: 'esp32' };
const CHIP_NAME = Object.fromEntries(Object.entries(COPY.meta.chips).map(([slug, c]) => [slug, c.name]));
const projects = PROCURE_TEMPLATES.filter((t) => t.id in COPY.meta.projects).map((t) => {
  const board = getPart(t.board);
  return { t, w: WORKS[t.id], board, chip: CHIP_SLUG[board.board.chip], meta: COPY.meta.projects[t.id] };
});

// Page chrome shared by every topic page: content column, section headings, links.
const MAIN = 'topic mx-auto w-full max-w-[880px] flex-1 px-6 pt-10 pb-16 max-md:px-4 max-md:pt-6 max-md:pb-12';
const BTN = 'inline-flex h-9 items-center rounded-md px-4 text-[13px] font-medium max-md:h-11';
const tag = (s) => `<span class="rounded-full bg-field px-2 py-0.5 font-mono text-[11px] text-fg">${esc(s)}</span>`;
// Visible trail matching the BreadcrumbList JSON-LD (DESIGN_V2 §13); links are [text, relative href], the last item is plain
// Result status colours from the lab (DESIGN_V2 §13): simulated = ok, estimated = warn, needs hardware = bad
const TIER_TONE = ['border-ok/40 bg-ok-bg [&_h3]:text-ok-ink', 'border-warn/40 bg-warn-bg [&_h3]:text-warn-ink', 'border-bad/40 bg-bad-bg [&_h3]:text-bad-ink'];
const homeHref = (loc, up) => (loc === 'en' ? up : `${up}index${sur(loc)}`);
const crumbNav = (C, links, cur) =>
  `<nav class="crumbs" aria-label="${esc(C.ui.crumbs)}">${links.map(([s, h]) => `<a href="${h}">${esc(s)}</a><span aria-hidden="true">/</span>`).join('')}<span aria-current="page">${esc(cur)}</span></nav>`;
const faqHtml = (C, faq) =>
  `<h2 id="faq">${esc(C.ui.faqTitle)}</h2>\n      ${faq.map(({ q, a }) => `<details class="border-b border-line-soft"><summary class="flex min-h-11 cursor-pointer items-center py-2 text-[14px] font-medium">${esc(q)}</summary><p class="pb-3">${esc(a)}</p></details>`).join('\n      ')}`;

function projectPage(loc, p) {
  const C = COPY[loc];
  const { t, w, board, chip, meta } = p;
  const name = tr(loc, w.title);
  const chipName = CHIP_NAME[chip];
  const boardName = tr(loc, board.name);
  const blurb = tr(loc, w.card.blurb);
  const L = LIMIT(loc);
  // After the chip name a leading article reads oddly ("ESP32-S3 The little figure…"), so English drops it there.
  const short = loc === 'en' ? name.replace(/^The /, '') : name;
  const h1 = fill(C.project.h1, { chip: chipName, name: short, parts: listOf(C, meta.tags) });
  const title = fit(
    [h1, fill(C.project.h1, { chip: chipName, name: short, parts: meta.tags[0] }), fill(C.project.h1Bare, { chip: chipName, name: short }), name].map(
      (s) => `${loc === 'en' ? titleCase(s) : s} | TryBoard`,
    ),
    L.title,
    `${loc} title for ${t.id}`,
  );
  const description = fit(C.project.desc.map((d) => fill(d, { blurb, chip: chipName, name })), L.desc, `${loc} description for ${t.id}`, 50);
  const lines = [...t.required.map((l) => ({ ...l, req: true })), ...t.suggested.map((l) => ({ ...l, req: false }))].map((l) => ({ ...l, part: getPart(l.partId) }));
  const pin = (s) => C.pins[s] ?? s;
  const wires = t.wiring.map((x) => ({ part: tr(loc, getPart(x.part).name), pin: pin(x.pin), net: x.via ? `${x.net} (${C.via[x.via]})` : x.net }));

  // Trust tiers only state what the catalog's sim levels and firmware flags say (no per-project claims beyond that).
  // Cables and breadboard bits carry no behaviour to check, so listing them under "needs hardware" would only add noise.
  const names = (lvl) => [...new Set(lines.filter((l) => l.part.sim.level === lvl && !PASSIVE_KINDS.has(l.part.kind)).map((l) => tr(loc, l.part.name)))];
  const [sim, est, none] = [names('verified'), names('estimated'), names('none')];
  const tiers = [
    [C.ui.tierSim, [sim.length ? fill(C.ui.tierSimText, { parts: listOf(C, sim) }) : C.ui.tierSimNone]],
    [C.ui.tierEst, [...(est.length ? [fill(C.ui.tierEstParts, { parts: listOf(C, est) })] : []), C.ui.tierEstPower, ...(meta.ble ? [C.ui.tierEstBle] : [])]],
    [C.ui.tierHw, [...(none.length ? [fill(C.ui.tierHwParts, { parts: listOf(C, none) })] : []), ...(t.firmware.wifi ? [C.ui.tierHwWifi] : []), C.ui.tierHwAll]],
  ];
  const byNet = new Map();
  for (const x of t.wiring.filter((x) => /^GPIO\d/.test(x.net))) byNet.set(x.net, [...new Set([...(byNet.get(x.net) ?? []), pin(x.pin)])]);
  const gpio = [...byNet].map(([net, ps]) => `${net} (${ps.join(C.list.sep)})`);
  const faq = [
    { q: fill(C.project.q1, { name }), a: fill(C.project.a1, { chip: chipName }) },
    { q: fill(C.project.q2, { name }), a: gpio.length ? stop(C, listOf(C, gpio)) : fill(C.project.a2none, { board: boardName }) },
    { q: fill(C.project.q3, { name }), a: tiers[2][1].join(loc === 'en' || loc === 'ko' ? ' ' : '') },
  ];
  const cps = w.checkpoints.map((id) => LEVELS[id]).filter(Boolean);
  const same = projects.filter((o) => o.chip === chip && o.t.id !== t.id);
  const labUrl = `../app?work=${t.id}#bench`;

  // HowTo needs real steps: the wiring per part, then opening the lab; works with nothing to wire are articles instead.
  const byPart = new Map();
  for (const x of wires) byPart.set(x.part, [...(byPart.get(x.part) ?? []), `${x.pin} → ${x.net}`]);
  const url = absUrl(`projects/${t.id}`, loc);
  const article = t.wiring.length
    ? ld({
        '@type': 'HowTo',
        name: h1,
        description,
        inLanguage: loc,
        supply: [...new Set(lines.map((l) => tr(loc, l.part.name)))].map((n) => ({ '@type': 'HowToSupply', name: n })),
        step: [...[...byPart].map(([part, ws]) => ({ '@type': 'HowToStep', name: part, text: ws.join(C.list.sep) })), { '@type': 'HowToStep', name: C.ui.openLab, text: description, url: `${SITE}/app?work=${t.id}` }],
      })
    : ld({ '@type': 'TechArticle', headline: h1, description, inLanguage: loc, url, about: [chipName, ...meta.tags] });

  const main = `<main class="${MAIN}">
      ${crumbNav(C, [['TryBoard', homeHref(loc, '../')], [C.ui.projects, `../projects${sur(loc)}`]], name)}
      <h1>${esc(h1)}</h1>
      <p class="lede">${esc(stop(C, blurb))} ${esc(fill(C.ui.lede2, { board: boardName }))}</p>
      <div class="mt-3 flex flex-wrap gap-1.5">${[chipName, ...meta.tags].map(tag).join('')}</div>
      <div class="mt-5 flex flex-wrap items-center gap-2">
        <a id="openLab" class="${BTN} bg-accent-strong text-on-accent hover:opacity-90" href="${labUrl}">${esc(C.ui.openLab)}</a>
        <a class="${BTN} border border-line text-fg hover:border-hover-line" href="#parts">${esc(C.ui.seeParts)}</a>
      </div>

      <h2 id="wiring">${esc(C.ui.wiringTitle)}</h2>
      ${
        wires.length
          ? `<p>${esc(C.ui.wiringIntro)}</p>
      <div class="mt-3 overflow-x-auto rounded-[10px] border border-line"><table class="w-full min-w-[460px] text-[13px]">
        <thead><tr class="bg-field text-left text-muted"><th class="px-3 py-2 font-medium">${esc(C.ui.thPart)}</th><th class="px-3 py-2 font-medium">${esc(C.ui.thPin)}</th><th class="px-3 py-2 font-medium">${esc(C.ui.thNet)}</th></tr></thead>
        <tbody>${wires.map((x) => `<tr class="border-t border-line-soft"><td class="px-3 py-1.5">${esc(x.part)}</td><td class="px-3 py-1.5 font-mono">${esc(x.pin)}</td><td class="px-3 py-1.5 font-mono">${esc(x.net)}</td></tr>`).join('')}</tbody>
      </table></div>`
          : `<p>${esc(fill(C.ui.noWiring, { board: boardName }))}</p>`
      }

      <h2 id="parts">${esc(C.ui.partsTitle)}</h2>
      <ul class="grid grid-cols-2 gap-3 max-md:grid-cols-1">${lines.map((l) => `<li class="rounded-[10px] border border-line bg-surface px-3.5 py-3"><b class="text-[14px]">${esc(tr(loc, l.part.name))}</b><span class="mt-0.5 block font-mono text-[12px] text-muted">${esc(fill(C.ui.qty, { n: l.qty }))} · ${esc(l.req ? C.ui.required : C.ui.suggested)}</span><p class="mt-1 text-[13px]">${esc(tr(loc, l.why))}</p></li>`).join('')}</ul>

      <h2 id="trust">${esc(C.ui.tierTitle)}</h2>
      <div class="grid grid-cols-3 gap-3 max-md:grid-cols-1">${tiers
        .map(([h, ps], i) => `<section class="rounded-[10px] border px-3.5 py-3 ${TIER_TONE[i]}"><h3>${esc(h)}</h3>${ps.map((s) => `<p class="mt-1 text-[13px]">${esc(s)}</p>`).join('')}</section>`)
        .join('')}</div>

      <h2 id="checkpoints">${esc(C.ui.checkpointsTitle)}</h2>
      <p>${esc(fill(C.ui.checkpointsIntro, { name, n: cps.length }))}</p>
      <ol class="steps">${cps.map((c) => `<li><b>${esc(tr(loc, c.title))}</b>${esc(C.list.colon)}${esc(stop(C, tr(loc, c.goal)))}</li>`).join('')}</ol>

      ${faqHtml(C, faq)}

      <h2 id="related">${esc(C.ui.relatedTitle)}</h2>
      ${same.length ? `<p class="mb-1">${esc(fill(C.ui.sameChip, { chip: chipName }))}</p><ul class="links">${same.map((o) => `<li><a href="./${o.t.id}${sur(loc)}">${esc(tr(loc, o.w.title))}</a></li>`).join('')}</ul>` : ''}
      <ul class="links"><li><a href="../chips/${chip}${sur(loc)}">${esc(fill(C.ui.chipLink, { chip: chipName }))}</a></li><li><a href="../projects${sur(loc)}">${esc(C.ui.allProjects)}</a></li></ul>
    </main>`;
  return page({
    locale: loc,
    dir: 'projects',
    base: t.id,
    title,
    description,
    css: '../src/seo/topics.css',
    label: name,
    crumbs: [[C.ui.projects, absUrl('projects', loc)]],
    head: article + faqLd(faq),
    main,
  });
}

function projectsIndex(loc) {
  const C = COPY[loc];
  const P = C.projectsIndex;
  const card = (p, up) =>
    `<li class="rounded-xl border border-line bg-surface px-4 py-3.5"><h3><a href="${up}projects/${p.t.id}${sur(loc)}">${esc(tr(loc, p.w.title))}</a></h3><span class="font-mono text-[11px] text-muted">${esc(CHIP_NAME[p.chip])} · ${esc(p.meta.tags.join(' · '))}</span><p class="mt-1.5 text-[13px]">${esc(stop(C, tr(loc, p.w.card.blurb)))}</p></li>`;
  const main = `<main class="${MAIN}">
      ${crumbNav(C, [['TryBoard', homeHref(loc, './')]], C.ui.projects)}
      <h1>${esc(P.h1)}</h1>
      <p class="lede">${esc(P.intro)}</p>
      <ul class="mt-6 grid grid-cols-2 gap-3 max-md:grid-cols-1">${projects.map((p) => card(p, './')).join('\n        ')}</ul>
      <h2>${esc(C.ui.relatedTitle)}</h2>
      <ul class="links"><li><a href="./chips${sur(loc)}">${esc(C.ui.allChips)}</a></li></ul>
    </main>`;
  const list = ld({ '@type': 'ItemList', name: P.h1, itemListElement: projects.map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: absUrl(`projects/${p.t.id}`, loc), name: tr(loc, p.w.title) })) });
  return page({ locale: loc, base: 'projects', title: P.title, description: P.description, css: './src/seo/topics.css', label: C.ui.projects, head: list, main });
}

function chipPage(loc, slug) {
  const C = COPY[loc];
  const K = C.chips[slug];
  const name = CHIP_NAME[slug];
  const mine = projects.filter((p) => p.chip === slug);
  const sect = (id, h, xs) => `<h2 id="${id}">${esc(h)}</h2>\n      <ul class="facts">${xs.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
  const main = `<main class="${MAIN}">
      ${crumbNav(C, [['TryBoard', homeHref(loc, '../')], [C.ui.chips, `../chips${sur(loc)}`]], name)}
      <h1>${esc(K.h1)}</h1>
      <p class="mt-1 font-mono text-[12px] text-muted">${esc(K.core)}</p>
      <p class="lede">${esc(K.intro)}</p>
      ${sect('simulated', C.ui.simTitle, K.sim)}
      ${sect('estimated', C.ui.estTitle, K.est)}
      ${sect('hardware', C.ui.hwTitle, K.hw)}
      <h2 id="projects">${esc(fill(C.ui.projectsOn, { chip: name }))}</h2>
      ${
        mine.length
          ? `<ul class="links">${mine.map((p) => `<li><a href="../projects/${p.t.id}${sur(loc)}">${esc(tr(loc, p.w.title))}</a> <span class="text-muted">· ${esc(p.meta.tags.join(' · '))}</span></li>`).join('')}</ul>`
          : `<p>${esc(C.ui.noProjects)}</p><p class="mt-3"><a class="${BTN} bg-accent-strong text-on-accent hover:opacity-90" href="../app?work=blank#bench">${esc(C.ui.openBlank)}</a></p>`
      }
      ${faqHtml(C, K.faq)}
      <h2 id="related">${esc(C.ui.relatedTitle)}</h2>
      <ul class="links"><li><a href="../chips${sur(loc)}">${esc(C.ui.allChips)}</a></li><li><a href="../projects${sur(loc)}">${esc(C.ui.allProjects)}</a></li></ul>
    </main>`;
  return page({ locale: loc, dir: 'chips', base: slug, title: K.title, description: K.description, css: '../src/seo/topics.css', label: name, crumbs: [[C.ui.chips, absUrl('chips', loc)]], head: faqLd(K.faq), main });
}

function chipsIndex(loc) {
  const C = COPY[loc];
  const P = C.chipsIndex;
  const main = `<main class="${MAIN}">
      ${crumbNav(C, [['TryBoard', homeHref(loc, './')]], C.ui.chips)}
      <h1>${esc(P.h1)}</h1>
      <p class="lede">${esc(P.intro)}</p>
      <ul class="mt-6 grid grid-cols-3 gap-3 max-md:grid-cols-1">${Object.keys(CHIP_NAME)
        .map((slug) => {
          const K = C.chips[slug];
          const n = projects.filter((p) => p.chip === slug).length;
          return `<li class="rounded-xl border border-line bg-surface px-4 py-3.5"><h3><a href="./chips/${slug}${sur(loc)}">${esc(CHIP_NAME[slug])}</a></h3><span class="font-mono text-[11px] text-muted">${esc(K.core)}</span><p class="mt-1.5 text-[13px]">${esc(K.description)}</p>${n ? `<p class="mt-1 text-[12px] text-muted">${esc(fill(C.ui.nProjects, { n }))}</p>` : ''}</li>`;
        })
        .join('\n        ')}</ul>
      <h2>${esc(C.ui.relatedTitle)}</h2>
      <ul class="links"><li><a href="./projects${sur(loc)}">${esc(C.ui.allProjects)}</a></li></ul>
    </main>`;
  return page({ locale: loc, base: 'chips', title: P.title, description: P.description, css: './src/seo/topics.css', label: C.ui.chips, main });
}

/** PLAN S-04: Pages serves 404.html (status 404) for unknown paths instead of the SPA fallback; noindex, links are
 *  root-absolute because it answers at any depth. One English page plus each language's own home link. */
function notFoundPage() {
  const C = COPY.en;
  const main = `<main class="${MAIN}">
      <p class="font-mono text-[12px] text-muted">404</p>
      <h1>Page not found</h1>
      <p class="lede">This address does not exist on TryBoard (it may have moved). Pick up from one of these pages instead.</p>
      <p class="mt-6 flex flex-wrap gap-2"><a class="${BTN} bg-accent-strong text-on-accent hover:opacity-90" href="/projects">${esc(C.ui.projects)}</a><a class="${BTN} border border-line bg-surface text-fg hover:border-hover-line" href="/chips">${esc(C.ui.chips)}</a><a class="${BTN} border border-line bg-surface text-fg hover:border-hover-line" href="/select">Pick a board</a></p>
      <h2>Home in your language</h2>
      <ul class="links">${LOCALES.map((l) => `<li lang="${l.html}"><a href="/${l.id === 'en' ? '' : `index.${l.id}`}">TryBoard · ${esc(l.label)}</a></li>`).join('')}</ul>
    </main>`;
  return page({ base: '404', title: 'Page not found · TryBoard', description: 'This page does not exist on TryBoard. Browse projects, chips or the board picker instead.', css: './src/seo/topics.css', label: 'Page not found', main, notFound: true });
}
// Regenerate from scratch so a removed project or chip leaves no stale page behind.
for (const d of ['projects', 'chips']) {
  rmSync(join(WEB, d), { recursive: true, force: true });
  mkdirSync(join(WEB, d));
}
const out = [];
const put = (rel, html) => {
  writeFileSync(join(WEB, rel), html);
  out.push(rel);
};
for (const loc of LOCS) {
  const s = sur(loc);
  put(`projects${s}.html`, projectsIndex(loc));
  put(`chips${s}.html`, chipsIndex(loc));
  for (const p of projects) put(`projects/${p.t.id}${s}.html`, projectPage(loc, p));
  for (const slug of Object.keys(CHIP_NAME)) put(`chips/${slug}${s}.html`, chipPage(loc, slug));
}
put('404.html', notFoundPage());
console.log(`topics: ${out.length} pages (${projects.length} projects, ${Object.keys(CHIP_NAME).length} chips, ${LOCS.length} locales)`);
