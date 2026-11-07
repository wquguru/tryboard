// Mount a page that tools/seo/prerender.mjs prerendered into #root > [data-pr] (PLAN S-04).
import type { ReactNode } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { locale } from '../i18n';

/** Hydrate the prerendered markup when it was rendered for this visitor's language, so the first paint (and LCP
 *  element) survives the mount; otherwise (other language, dev server without prerender) replace #root as before. */
export function mountPage(app: ReactNode) {
  const root = document.getElementById('root')!;
  const pr = root.querySelector<HTMLElement>(':scope > [data-pr]');
  const lang = document.documentElement.lang.split('-')[0];
  if (pr && lang === locale && !document.documentElement.hasAttribute('data-pr-hide')) hydrateRoot(pr, app);
  else createRoot(root).render(app);
}
