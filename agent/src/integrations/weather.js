// Clima con Open-Meteo (gratuito, sin clave). Coordenadas redondeadas a 2 decimales (~1 km) por privacidad.
import { getJson } from './http.js';

const WMO = {
  0: ['Despejado', 'sun'], 1: ['Mayormente despejado', 'sun'], 2: ['Parcialmente nublado', 'cloudsun'], 3: ['Nublado', 'cloud'],
  45: ['Niebla', 'fog'], 48: ['Niebla con escarcha', 'fog'], 51: ['Llovizna ligera', 'drizzle'], 53: ['Llovizna', 'drizzle'], 55: ['Llovizna intensa', 'drizzle'],
  61: ['Lluvia ligera', 'rain'], 63: ['Lluvia', 'rain'], 65: ['Lluvia intensa', 'rain'], 66: ['Lluvia helada', 'rain'], 67: ['Lluvia helada', 'rain'],
  71: ['Nieve ligera', 'snow'], 73: ['Nieve', 'snow'], 75: ['Nieve intensa', 'snow'], 77: ['Granizo fino', 'snow'],
  80: ['Chubascos', 'rain'], 81: ['Chubascos', 'rain'], 82: ['Chubascos fuertes', 'rain'], 85: ['Chubascos de nieve', 'snow'], 86: ['Chubascos de nieve', 'snow'],
  95: ['Tormenta', 'storm'], 96: ['Tormenta con granizo', 'storm'], 99: ['Tormenta con granizo', 'storm'],
};
const desc = (c) => WMO[c] ?? ['—', 'cloud'];

export async function weather({ lat, lon, name }) {
  const la = Math.round(lat * 100) / 100, lo = Math.round(lon * 100) / 100;
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${la}&longitude=${lo}`
    + '&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m,precipitation'
    + '&hourly=temperature_2m,precipitation_probability,weather_code&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max,uv_index_max'
    + '&timezone=auto&forecast_days=5';
  const j = await getJson(url, { ttlMs: 10 * 60e3 });
  const c = j.current;
  const nowIdx = Math.max(0, j.hourly.time.findIndex((t) => t >= c.time));
  return {
    place: name,
    current: { temp: c.temperature_2m, feels: c.apparent_temperature, humidity: c.relative_humidity_2m, wind: c.wind_speed_10m, precip: c.precipitation, isDay: !!c.is_day, code: c.weather_code, text: desc(c.weather_code)[0], icon: desc(c.weather_code)[1] },
    hourly: j.hourly.time.slice(nowIdx, nowIdx + 12).map((t, i) => ({ t, temp: j.hourly.temperature_2m[nowIdx + i], pop: j.hourly.precipitation_probability[nowIdx + i], icon: desc(j.hourly.weather_code[nowIdx + i])[1] })),
    daily: j.daily.time.map((d, i) => ({ d, max: j.daily.temperature_2m_max[i], min: j.daily.temperature_2m_min[i], pop: j.daily.precipitation_probability_max[i], uv: j.daily.uv_index_max[i], icon: desc(j.daily.weather_code[i])[1], text: desc(j.daily.weather_code[i])[0], sunrise: j.daily.sunrise[i], sunset: j.daily.sunset[i] })),
  };
}

export async function geocode(q) {
  const j = await getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=es&format=json`, { ttlMs: 24 * 3600e3 });
  return (j.results ?? []).map((r) => ({ name: r.name, admin: r.admin1, country: r.country, lat: r.latitude, lon: r.longitude }));
}
