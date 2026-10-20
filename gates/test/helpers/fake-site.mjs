// An in-process site for the smoke and search gates: a `node:http` server built from the same spec the
// gate reads, so the passing case needs no hand-written HTML and a failing case is one tweak away.
//
// Nothing here reaches the network. Each channel gets its own server on an ephemeral port, which is
// also what makes the channel-isolation check real: a route of one channel genuinely does not exist on
// the other's origin.

import http from 'node:http';

const servers = [];

function page({ title, lang, canonical, body = '' }) {
  return `<!doctype html>
<html lang="${lang}">
<head><meta charset="utf-8"><title>${title}</title><link rel="canonical" href="${canonical}"></head>
<body><header><nav>nav</nav></header><main><h1>${title}</h1>${body}</main><footer>footer</footer></body>
</html>`;
}

function sitemap(locations) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${locations.map((loc) => `  <url><loc>${loc}</loc></url>`).join('\n')}
</urlset>`;
}

/**
 * Serve one channel of a spec.
 *
 * @param {object} specValue          the stage spec (its channel origin is rewritten to the real one)
 * @param {string} channelCodeName
 * @param {(site: {pages: Map, origin: string, spec: object}) => void} [tweak]  break exactly one thing
 */
export async function serveChannel(specValue, channelCodeName, tweak = null) {
  const channel = specValue.channels.find((candidate) => candidate.codeName === channelCodeName);
  if (!channel) throw new Error(`no channel '${channelCodeName}' in the spec`);

  const pages = new Map();
  const state = { pages, origin: '', spec: specValue, channel, searchHits: null };

  const server = http.createServer((request, response) => {
    const url = new URL(request.url, state.origin);
    const handler = pages.get(url.pathname);
    if (typeof handler === 'function') {
      handler(url, response);
      return;
    }
    if (handler) {
      response.writeHead(handler.status, { 'content-type': handler.contentType ?? 'text/html; charset=utf-8' });
      response.end(handler.body);
      return;
    }
    response.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><html lang="en"><head><title>Not found</title></head><body>404</body></html>');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  state.origin = origin;
  channel.origin = origin;

  const sitemapLocations = [];
  for (const route of specValue.routes) {
    if (route.channel !== channelCodeName) continue;
    for (const [culture, variant] of Object.entries(route.variants)) {
      const canonical = `${origin}${variant.path}`;
      pages.set(variant.path, {
        status: 200,
        body: page({ title: variant.title ?? route.routeKey, lang: culture, canonical }),
      });
      if (route.inSitemap && !route.container) sitemapLocations.push(canonical);
    }
  }

  pages.set('/robots.txt', {
    status: 200,
    contentType: 'text/plain; charset=utf-8',
    body: `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`,
  });
  pages.set('/sitemap.xml', {
    status: 200,
    contentType: 'application/xml; charset=utf-8',
    body: sitemap(sitemapLocations),
  });

  // Search, when the spec has it: a real query filter over the route titles, so a seed term finds
  // something and a nonsense term does not.
  const searchRoute = specValue.routes.find((route) => route.archetype === 'search' && route.channel === channelCodeName);
  if (searchRoute) {
    for (const [culture, variant] of Object.entries(searchRoute.variants)) {
      pages.set(variant.path, (url, response) => {
        const term = (url.searchParams.get('q') ?? '').trim().toLowerCase();
        const corpus = specValue.routes
          .filter((route) => route.channel === channelCodeName && route.variants[culture] && route.archetype !== 'search')
          .map((route) => ({ routeKey: route.routeKey, ...route.variants[culture] }));
        const hits = term.length === 0 ? [] : corpus.filter((entry) => `${entry.title} ${entry.routeKey}`.toLowerCase().includes(term));
        const count = state.searchHits === null ? hits.length : state.searchHits;
        const body = `<div data-search-results="${count}">${hits
          .map((hit) => `<article data-search-result><a href="${hit.path}">${hit.title}</a></article>`)
          .join('')}${hits.length === 0 ? '<p>Nothing matched that search.</p>' : ''}</div>`;
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(page({ title: `Search — ${term || 'everything'}`, lang: culture, canonical: `${origin}${variant.path}`, body }));
      });
    }
  }

  if (tweak) tweak(state);

  return {
    origin,
    pages,
    state,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** Serve every channel of a spec. */
export async function serveAll(specValue, tweak = null) {
  const sites = [];
  for (const channel of specValue.channels) {
    sites.push(await serveChannel(specValue, channel.codeName, tweak));
  }
  return {
    sites,
    close: async () => {
      for (const site of sites) await site.close();
    },
  };
}

process.on('exit', () => {
  for (const server of servers) {
    try {
      server.close();
    } catch {
      // best effort
    }
  }
});
