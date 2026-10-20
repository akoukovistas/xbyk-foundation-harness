import { channels } from './channels.ts';
export const routes = [
  { routeKey: 'home', archetype: 'home', channel: 'AcmeWeb', inSitemap: true, container: false, variants: { 'en-US': { path: '/' } } },
  { routeKey: 'about', archetype: 'inner', channel: 'AcmeWeb', inSitemap: true, container: false, variants: { 'en-US': { path: '/about' } } },
] as const;
export const allLocalizedRoutes = routes.flatMap((route) =>
  Object.entries(route.variants).map(([culture, variant]) => ({ ...route, culture, path: variant.path })));
export { channels };
