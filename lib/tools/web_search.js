const net = require('./net.js');

// DuckDuckGo HTML page -> list of results
function parseDuck(html) {
  return html.split(/class="result__a"/).slice(1).map(part => {
    let url = /href="([^"]+)"/.exec(part)?.[1] || '';
    const real = /[?&]uddg=([^&"]+)/.exec(url);
    if (real) url = decodeURIComponent(real[1]);
    return {
      title: net.toText(/>([\s\S]*?)<\/a>/.exec(part)?.[1] || ''), url,
      content: net.toText(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/.exec(part)?.[1] || '')
    };
  });
}

module.exports = {
  description: 'Search the web. Returns titles, addresses and short snippets. Use web_fetch to read a page.',
  parameters: { type: 'object', properties: { query: { type: 'string', description: 'search query' } }, required: ['query'] },
  async run({ query }, cfg, signal) {
    const template = cfg.search_url || 'https://html.duckduckgo.com/html/?q={query}';
    const body = await net.get(template.replace('{query}', encodeURIComponent(String(query ?? ''))), cfg.proxy, signal);
    let list;
    try { list = JSON.parse(body).results; } catch { list = parseDuck(body); }   // SearXNG JSON or DuckDuckGo
    if (!list?.length) return 'No results. The search site may have asked for a captcha: tor_new_ip (if offered) may help, once or twice.';
    return list.slice(0, 6).map((r, i) => `${i + 1}. ${r.title}\n${r.url}\n${r.content || ''}`).join('\n\n');
  },
  parseDuck
};
