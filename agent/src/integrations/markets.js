// Mercados: criptomonedas (CoinGecko, gratuito sin clave) y acciones/índices/divisas (Yahoo Finance chart API).
// Las peticiones salen SIEMPRE del PC (el móvil no habla con terceros) y se cachean para respetar límites.
import { getJson } from './http.js';

const RANGES = {
  '1D': { y: ['1d', '5m'], cg: 1 }, '1W': { y: ['5d', '30m'], cg: 7 }, '1M': { y: ['1mo', '1d'], cg: 30 },
  '6M': { y: ['6mo', '1d'], cg: 180 }, '1Y': { y: ['1y', '1d'], cg: 365 }, '5Y': { y: ['5y', '1wk'], cg: 1825 },
};
export const RANGE_KEYS = Object.keys(RANGES);

export async function cryptoQuotes(ids, vs = 'usd') {
  if (!ids.length) return [];
  const j = await getJson(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=${vs}&ids=${ids.map(encodeURIComponent).join(',')}&sparkline=true&price_change_percentage=24h`, { ttlMs: 90e3 });
  return j.map((c) => ({
    kind: 'crypto', id: c.id, symbol: c.symbol.toUpperCase(), name: c.name, price: c.current_price, change: c.price_change_percentage_24h,
    high: c.high_24h, low: c.low_24h, cap: c.market_cap, currency: vs.toUpperCase(),
    spark: (c.sparkline_in_7d?.price ?? []).filter((_, i, a) => i % Math.max(1, Math.floor(a.length / 48)) === 0),
  }));
}

async function yahoo(symbol, range = '1D') {
  const [r, i] = RANGES[range].y;
  const j = await getJson(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${r}&interval=${i}&includePrePost=false`, { ttlMs: range === '1D' ? 60e3 : 15 * 60e3 });
  const res = j.chart?.result?.[0];
  if (!res) throw new Error(`Símbolo no encontrado: ${symbol}`);
  const closes = res.indicators.quote[0].close;
  const points = res.timestamp.map((t, k) => [t * 1000, closes[k]]).filter((p) => p[1] !== null);
  return { meta: res.meta, points };
}

export async function stockQuotes(symbols) {
  const out = await Promise.allSettled(symbols.map(async (s) => {
    const { meta, points } = await yahoo(s, '1D');
    const prev = meta.chartPreviousClose ?? meta.previousClose;
    const price = meta.regularMarketPrice;
    return {
      kind: /^\^/.test(s) ? 'index' : /=X$/.test(s) ? 'fx' : 'stock', id: s, symbol: s, name: meta.shortName ?? meta.longName ?? s,
      price, change: prev ? ((price - prev) / prev) * 100 : null, currency: meta.currency, high: meta.regularMarketDayHigh, low: meta.regularMarketDayLow,
      marketState: meta.marketState ?? null, spark: points.map((p) => p[1]).filter((_, k, a) => k % Math.max(1, Math.floor(a.length / 48)) === 0),
    };
  }));
  return out.filter((r) => r.status === 'fulfilled').map((r) => r.value);
}

export async function chart(kind, id, range = '1D', vs = 'usd') {
  if (!RANGES[range]) throw new Error('Rango inválido');
  if (kind === 'crypto') {
    const j = await getJson(`https://api.coingecko.com/api/v3/coins/${encodeURIComponent(id)}/market_chart?vs_currency=${vs}&days=${RANGES[range].cg}`, { ttlMs: range === '1D' ? 120e3 : 30 * 60e3 });
    return { id, range, points: j.prices.map(([t, p]) => [t, p]) };
  }
  const { points } = await yahoo(id, range);
  return { id, range, points };
}
