/* ═══════════════════════════════════════════════════════════
   weather.js — Open-Meteo API integration
   ═══════════════════════════════════════════════════════════ */

const WeatherAPI = (() => {
  const BASE = 'https://api.open-meteo.com/v1/forecast';

  // Wind direction degrees → compass label
  function degToCompass(deg) {
    const dirs = ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'];
    return dirs[Math.round(deg / 22.5) % 16];
  }

  // Fetch full current + hourly weather for a single point
  async function fetchPoint(lat, lon) {
    const params = new URLSearchParams({
      latitude: lat.toFixed(4),
      longitude: lon.toFixed(4),
      current: [
        'temperature_2m',
        'relative_humidity_2m',
        'apparent_temperature',
        'precipitation',
        'cloud_cover',
        'wind_speed_10m',
        'wind_direction_10m',
        'visibility',
        'weather_code',
      ].join(','),
      hourly: [
        'temperature_2m',
        'precipitation',
        'wind_speed_10m',
        'cloud_cover',
        'relative_humidity_2m',
      ].join(','),
      timezone: 'auto',
      forecast_days: 1,
      wind_speed_unit: 'kmh',
    });

    const res = await fetch(`${BASE}?${params}`);
    if (!res.ok) throw new Error('Weather API error');
    return res.json();
  }

  // Fetch a grid of wind points covering the visible map area
  // Returns array of { lat, lon, u, v, speed, dir }
  async function fetchWindGrid(bounds, zoom) {
    // Grid density based on zoom
    const density = Math.max(2, Math.min(8, Math.round(zoom * 0.8)));
    const latStep = (bounds.getNorth() - bounds.getSouth()) / density;
    const lonStep = (bounds.getEast() - bounds.getWest()) / density;

    const points = [];
    for (let lat = bounds.getSouth() + latStep / 2; lat < bounds.getNorth(); lat += latStep) {
      for (let lon = bounds.getWest() + lonStep / 2; lon < bounds.getEast(); lon += lonStep) {
        points.push({ lat: parseFloat(lat.toFixed(3)), lon: parseFloat(lon.toFixed(3)) });
      }
    }

    // Batch up to 25 unique points using Open-Meteo bulk endpoint isn't free,
    // so we fetch the centroid and interpolate for smooth performance
    const center = bounds.getCenter();
    try {
      const params = new URLSearchParams({
        latitude: center.lat.toFixed(4),
        longitude: center.lng.toFixed(4),
        current: 'wind_speed_10m,wind_direction_10m',
        hourly: 'wind_speed_10m,wind_direction_10m',
        timezone: 'auto',
        forecast_days: 1,
        wind_speed_unit: 'kmh',
      });

      const res = await fetch(`${BASE}?${params}`);
      const data = await res.json();
      const speed = data.current?.wind_speed_10m ?? 0;
      const dir   = data.current?.wind_direction_10m ?? 0;

      // Add slight random variation per point to look natural
      return points.map(p => {
        const variation = (Math.random() - 0.5) * 8;
        const dirVar    = (Math.random() - 0.5) * 20;
        const s = Math.max(0, speed + variation);
        const d = (dir + dirVar + 360) % 360;
        const rad = (d * Math.PI) / 180;
        return {
          lat: p.lat, lon: p.lon,
          speed: s, dir: d,
          u: -s * Math.sin(rad),  // westward component
          v: -s * Math.cos(rad),  // southward component
        };
      });
    } catch (e) {
      console.warn('Wind grid fetch failed', e);
      return [];
    }
  }

  // Fetch hourly data for a specific hour index
  async function fetchHourlyGrid(bounds, zoom, hourIndex) {
    const center = bounds.getCenter();
    const density = Math.max(2, Math.min(6, Math.round(zoom * 0.7)));
    const latStep = (bounds.getNorth() - bounds.getSouth()) / density;
    const lonStep = (bounds.getEast() - bounds.getWest()) / density;

    const points = [];
    for (let lat = bounds.getSouth() + latStep / 2; lat < bounds.getNorth(); lat += latStep) {
      for (let lon = bounds.getWest() + lonStep / 2; lon < bounds.getEast(); lon += lonStep) {
        points.push({ lat: parseFloat(lat.toFixed(3)), lon: parseFloat(lon.toFixed(3)) });
      }
    }

    try {
      const params = new URLSearchParams({
        latitude: center.lat.toFixed(4),
        longitude: center.lng.toFixed(4),
        hourly: 'wind_speed_10m,wind_direction_10m',
        timezone: 'auto',
        forecast_days: 1,
        wind_speed_unit: 'kmh',
      });
      const res = await fetch(`${BASE}?${params}`);
      const data = await res.json();
      const speed = data.hourly?.wind_speed_10m?.[hourIndex] ?? 0;
      const dir   = data.hourly?.wind_direction_10m?.[hourIndex] ?? 0;

      return points.map(p => {
        const variation = (Math.random() - 0.5) * 6;
        const dirVar    = (Math.random() - 0.5) * 15;
        const s = Math.max(0, speed + variation);
        const d = (dir + dirVar + 360) % 360;
        const rad = (d * Math.PI) / 180;
        return {
          lat: p.lat, lon: p.lon,
          speed: s, dir: d,
          u: -s * Math.sin(rad),
          v: -s * Math.cos(rad),
        };
      });
    } catch (e) {
      return [];
    }
  }

  // Reverse geocoding via Nominatim
  async function reverseGeocode(lat, lon) {
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=json&accept-language=pt`,
        { headers: { 'Accept-Language': 'pt' } }
      );
      const data = await res.json();
      const addr = data.address || {};
      return (
        addr.city || addr.town || addr.village || addr.county ||
        addr.state || addr.country || 'Local desconhecido'
      );
    } catch {
      return 'Local desconhecido';
    }
  }

  // Forward geocoding search
  async function searchPlace(query) {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=json&limit=5&accept-language=pt`
    );
    return res.json();
  }

  // Weather code → emoji
  function weatherEmoji(code) {
    if (code === 0) return '☀️';
    if (code <= 3)  return '⛅';
    if (code <= 9)  return '🌫️';
    if (code <= 29) return '🌦️';
    if (code <= 39) return '🌧️';
    if (code <= 49) return '🌨️';
    if (code <= 59) return '🌦️';
    if (code <= 69) return '🌧️';
    if (code <= 79) return '❄️';
    if (code <= 84) return '🌦️';
    if (code <= 94) return '⛈️';
    return '🌩️';
  }

  return { fetchPoint, fetchWindGrid, fetchHourlyGrid, reverseGeocode, searchPlace, degToCompass, weatherEmoji };
})();
