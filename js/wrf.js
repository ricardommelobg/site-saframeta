/* ═══════════════════════════════════════════════════════════
   wrf.js — Ingestão no front-end do modelo CPTEC/INPE WRF 07km
   Lê data/wrf/meta.json, overlays PNG nativos (~7 km) e grids
   binários compactados (.bin.gz) para vento e consultas pontuais.
   ═══════════════════════════════════════════════════════════ */

const WRFData = (() => {
  let meta = null;
  let available = false;
  const gridCache = new Map(); // key -> Int16Array
  const inFlight = new Map();  // key -> Promise<Int16Array>

  async function init() {
    try {
      const res = await fetch('data/wrf/meta.json', { cache: 'no-store' });
      if (!res.ok) return false;
      const json = await res.json();
      if (!json?.hours?.length || !json?.bounds || !json?.data_grid) return false;
      meta = json;
      available = true;
      return true;
    } catch {
      available = false;
      return false;
    }
  }

  function isAvailable() { return available; }
  function getMeta() { return meta; }

  function hasCoverage(lat, lon) {
    if (!meta) return false;
    const [[south, west], [north, east]] = meta.bounds;
    return lat >= south && lat <= north && lon >= west && lon <= east;
  }

  function getHourEntry(hourIndex) {
    if (!meta?.hours?.length) return null;
    const byBrt = meta.hours.find(h => h.hour_brt === hourIndex);
    if (byBrt) return byBrt;
    const idx = ((hourIndex % meta.hours.length) + meta.hours.length) % meta.hours.length;
    return meta.hours[idx];
  }

  function getOverlayUrl(layerName, hourIndex) {
    const entry = getHourEntry(hourIndex);
    if (!entry) return null;
    const validLayers = new Set(['temperature', 'humidity', 'rain', 'clouds']);
    if (!validLayers.has(layerName)) return null;
    return `data/wrf/${entry.key}_${layerName}.png`;
  }

  async function gunzipArrayBuffer(response) {
    const rawBuf = await response.arrayBuffer();
    const bytes = new Uint8Array(rawBuf);
    // Verifica assinatura gzip (0x1f 0x8b): evita dupla descompressão se CDN enviar Content-Encoding: gzip
    if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
      if (typeof DecompressionStream === 'undefined') {
        throw new Error('DecompressionStream não suportado neste navegador');
      }
      const ds = new DecompressionStream('gzip');
      const stream = new Blob([rawBuf]).stream().pipeThrough(ds);
      return new Response(stream).arrayBuffer();
    }
    return rawBuf;
  }

  async function loadHourGrid(hourIndex) {
    const entry = getHourEntry(hourIndex);
    if (!entry) return null;

    if (gridCache.has(entry.key)) return gridCache.get(entry.key);
    if (inFlight.has(entry.key)) return inFlight.get(entry.key);

    const promise = (async () => {
      const res = await fetch(`data/wrf/${entry.key}_data.bin.gz`);
      if (!res.ok) throw new Error(`Falha ao carregar ${entry.key}_data.bin.gz`);
      const buf = await gunzipArrayBuffer(res);
      const arr = new Int16Array(buf);
      gridCache.set(entry.key, arr);
      return arr;
    })().finally(() => {
      inFlight.delete(entry.key);
    });

    inFlight.set(entry.key, promise);
    return promise;
  }

  function sampleFromArray(arr, lat, lon) {
    const { rows, cols, dlat, dlon } = meta.data_grid;
    const [[south, west], [north]] = meta.bounds;

    const rFloat = Math.max(0, Math.min(rows - 1.0001, (north - lat) / dlat));
    const cFloat = Math.max(0, Math.min(cols - 1.0001, (lon - west) / dlon));

    const r0 = Math.floor(rFloat);
    const c0 = Math.floor(cFloat);
    const r1 = Math.min(rows - 1, r0 + 1);
    const c1 = Math.min(cols - 1, c0 + 1);
    const dr = rFloat - r0;
    const dc = cFloat - c0;

    const planeSize = rows * cols;
    const bilerp = (plane, scale) => {
      const base = plane * planeSize;
      const v00 = arr[base + r0 * cols + c0];
      const v01 = arr[base + r0 * cols + c1];
      const v10 = arr[base + r1 * cols + c0];
      const v11 = arr[base + r1 * cols + c1];
      const top = v00 + dc * (v01 - v00);
      const bot = v10 + dc * (v11 - v10);
      return (top + dr * (bot - top)) / scale;
    };

    const temp = bilerp(0, 100);
    const humidity = Math.max(0, Math.min(100, bilerp(1, 10)));
    const rain = Math.max(0, bilerp(2, 100));
    const clouds = Math.max(0, Math.min(100, bilerp(3, 10)));
    const u_kmh = bilerp(4, 10);
    const v_kmh = bilerp(5, 10);

    const speed = Math.hypot(u_kmh, v_kmh);
    const dir = (Math.atan2(-u_kmh, -v_kmh) * 180 / Math.PI + 360) % 360;

    // Sensação térmica (Steadman / Australian Apparent Temperature)
    const e = (humidity / 100) * 6.105 * Math.exp((17.27 * temp) / (237.7 + temp));
    const apparent = temp + 0.33 * e - 0.70 * (speed / 3.6) - 4.0;

    return {
      temp,
      humidity: Math.round(humidity),
      rain: Number(rain.toFixed(2)),
      clouds: Math.round(clouds),
      u_kmh,
      v_kmh,
      speed,
      dir,
      apparent,
    };
  }

  function sampleCached(hourIndex, lat, lon) {
    if (!available || !hasCoverage(lat, lon)) return null;
    const entry = getHourEntry(hourIndex);
    if (!entry || !gridCache.has(entry.key)) return null;
    return sampleFromArray(gridCache.get(entry.key), lat, lon);
  }

  async function getWindField(bounds, zoom, hourIndex) {
    if (!available) return [];
    const arr = await loadHourGrid(hourIndex);
    if (!arr) return [];

    const [[mSouth, mWest], [mNorth, mEast]] = meta.bounds;
    const s = Math.max(mSouth, bounds.getSouth());
    const n = Math.min(mNorth, bounds.getNorth());
    const w = Math.max(mWest, bounds.getWest());
    const e = Math.min(mEast, bounds.getEast());
    if (s >= n || w >= e) return [];

    const density = Math.max(10, Math.min(18, Math.round(zoom * 2.2)));
    const latStep = (n - s) / density;
    const lonStep = (e - w) / density;

    const field = [];
    for (let lat = s + latStep * 0.5; lat < n; lat += latStep) {
      for (let lon = w + lonStep * 0.5; lon < e; lon += lonStep) {
        const pt = sampleFromArray(arr, lat, lon);
        field.push({
          lat,
          lon,
          speed: pt.speed,
          dir: pt.dir,
          // Canvas: +x é Leste (+u_kmh), +y é Sul (-v_kmh)
          u: pt.u_kmh,
          v: -pt.v_kmh,
        });
      }
    }
    return field;
  }

  async function fetchPointData(lat, lon, hourIndex) {
    const activeArr = await loadHourGrid(hourIndex);
    const curr = sampleFromArray(activeArr, lat, lon);

    // Carrega apenas a janela de 12h exibida na mini-previsão do popup (além da hora ativa)
    const totalHours = meta.hours.length;
    const nowHour = new Date().getHours();
    const startIdx = Math.max(0, nowHour - 1);
    const endIdx = Math.min(startIdx + 12, totalHours);
    const neededIndices = new Set();
    for (let i = startIdx; i < endIdx; i++) neededIndices.add(i);

    const hourArrays = new Array(totalHours).fill(null);
    await Promise.allSettled(
      Array.from(neededIndices).map(async (idx) => {
        const arr = await loadHourGrid(meta.hours[idx].hour_brt);
        hourArrays[idx] = arr;
      })
    );

    const hourlyTimes = [];
    const hourlyTemps = [];
    const hourlyRain = [];
    const hourlyWind = [];
    const hourlyClouds = [];
    const hourlyHumidity = [];

    for (let i = 0; i < totalHours; i++) {
      const hMeta = meta.hours[i];
      const arr = hourArrays[i] || activeArr;
      const sample = sampleFromArray(arr, lat, lon);
      hourlyTimes.push(hMeta.iso_brt);
      hourlyTemps.push(Number(sample.temp.toFixed(1)));
      hourlyRain.push(sample.rain);
      hourlyWind.push(Number(sample.speed.toFixed(1)));
      hourlyClouds.push(sample.clouds);
      hourlyHumidity.push(sample.humidity);
    }

    return {
      source: meta.source,
      current: {
        temperature_2m: Number(curr.temp.toFixed(1)),
        relative_humidity_2m: curr.humidity,
        apparent_temperature: Number(curr.apparent.toFixed(1)),
        precipitation: curr.rain,
        cloud_cover: curr.clouds,
        wind_speed_10m: Number(curr.speed.toFixed(1)),
        wind_direction_10m: Math.round(curr.dir),
        visibility: undefined,
      },
      hourly: {
        time: hourlyTimes,
        temperature_2m: hourlyTemps,
        precipitation: hourlyRain,
        wind_speed_10m: hourlyWind,
        cloud_cover: hourlyClouds,
        relative_humidity_2m: hourlyHumidity,
      },
    };
  }

  return {
    init,
    isAvailable,
    getMeta,
    hasCoverage,
    getHourEntry,
    getOverlayUrl,
    loadHourGrid,
    sampleCached,
    getWindField,
    fetchPointData,
  };
})();
