/* ═══════════════════════════════════════════════════════════
   app.js — Main orchestrator
   ═══════════════════════════════════════════════════════════ */

const App = (() => {
  let map;
  let activeLayer = 'wind';
  let currentWeatherData = null;
  let windRefreshTimer = null;
  let globalCities = [];

  let layerHourlyData = null;
  let layerLats = [];
  let layerLons = [];
  let currentSliderHour = new Date().getHours();

  const BR_CAPITALS = [
    { name: 'Manaus',         lat: -3.10,  lon: -60.02 },
    { name: 'Belém',          lat: -1.46,  lon: -48.50 },
    { name: 'Fortaleza',      lat: -3.72,  lon: -38.54 },
    { name: 'Recife',         lat: -8.05,  lon: -34.88 },
    { name: 'Salvador',       lat: -12.97, lon: -38.50 },
    { name: 'Brasília',       lat: -15.78, lon: -47.93 },
    { name: 'Belo Horizonte', lat: -19.92, lon: -43.94 },
    { name: 'Rio de Janeiro', lat: -22.91, lon: -43.17 },
    { name: 'São Paulo',      lat: -23.55, lon: -46.63 },
    { name: 'Curitiba',       lat: -25.43, lon: -49.27 },
    { name: 'Porto Alegre',   lat: -30.03, lon: -51.23 },
    { name: 'Goiânia',        lat: -16.68, lon: -49.26 },
    { name: 'Campo Grande',   lat: -20.44, lon: -54.65 },
    { name: 'Cuiabá',         lat: -15.60, lon: -56.10 },
    { name: 'Palmas',         lat: -10.18, lon: -48.35 },
  ];

  // ── Bootstrap ──────────────────────────────────────────────
  async function init() {
    try {
      const res = await fetch('data/cities.json');
      globalCities = await res.json();
    } catch(e) { console.warn('Could not load cities.json', e); }

    // 1. Init map com tiles de satélite ESRI
    map = MapController.init();

    // 2. Init wind canvas
    WindEngine.init(map);

    // 3. Init layer overlay
    LayerManager.init(map);

    // 4. Init UI controls
    UI.init();

    // 5. Map event: click → load weather at point
    map.on('click', async (e) => {
      const { lat, lng } = e.latlng;
      MapController.setClickMarker(lat, lng);
      loadWeatherAt(lat, lng);
    });

    // 6. Map event: mousemove → update coordinate display
    map.on('mousemove', (e) => {
      UI.updateCoords(e.latlng.lat, e.latlng.lng);
    });

    // 7. Map event: moveend → atualiza vento (heatmap é fixo ao Brasil, não precisa atualizar)
    map.on('moveend', debounce(() => {
      refreshWindField();
    }, 800));

    // 7.5 Verifica se há dados locais ingeridos do CPTEC WRF 07km
    const hasWrf = typeof WRFData !== 'undefined' ? await WRFData.init() : false;
    if (hasWrf) {
      const meta = WRFData.getMeta();
      console.info(`[SafraMeta] Fonte ativa: ${meta.source} (rodada ${meta.run_utc})`);
      if (LayerManager.setCityLabels) LayerManager.setCityLabels(BR_CAPITALS);
    }

    // 8. Carga inicial: vento + camada em paralelo
    await Promise.all([
      refreshWindField(),
      refreshLayerData(),
    ]);

    // 9. Start wind animation
    WindEngine.start();

    // 10. Hide loading screen
    setTimeout(() => UI.hideLoading(), 800);

    // 11. Auto-refresh a cada 10 minutos
    setInterval(() => {
      refreshWindField();
      refreshLayerData();
    }, 10 * 60 * 1000);
  }

  // ── Wind Field Refresh ─────────────────────────────────────
  async function refreshWindField() {
    if (activeLayer !== 'wind') return;
    refreshWindForHour(currentSliderHour);
  }

  // ── Hourly wind for time slider ────────────────────────────
  async function refreshWindForHour(hourIndex) {
    if (activeLayer !== 'wind') return;
    try {
      const bounds = map.getBounds();
      const zoom   = map.getZoom();
      const field  = (typeof WRFData !== 'undefined' && WRFData.isAvailable())
        ? await WRFData.getWindField(bounds, zoom, hourIndex)
        : await WeatherAPI.fetchHourlyGrid(bounds, zoom, hourIndex);
      if (field.length) WindEngine.setWindField(field);
    } catch (e) {
      console.warn('Hourly wind error:', e);
    }
  }

  // ── Layer data refresh ─────────────────────────────────────
  // Grade FIXA nos limites do Brasil. Heatmap consistente
  // independente do zoom/pan do usuário.
  function generateGrid() {
    layerLats = [];
    layerLons = [];
    const swLat = -33.75, neLat = 5.27;
    const swLon = -73.99, neLon = -34.79;
    const cols = 9, rows = 9;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const lat = swLat + ((neLat - swLat) / rows) * (r + 0.5);
        const lon = swLon + ((neLon - swLon) / cols) * (c + 0.5);
        layerLats.push(lat.toFixed(3));
        layerLons.push(lon.toFixed(3));
      }
    }

    BR_CAPITALS.forEach(c => {
      layerLats.push(c.lat.toFixed(3));
      layerLons.push(c.lon.toFixed(3));
    });
  }

  async function refreshLayerData() {
    if (typeof WRFData !== 'undefined' && WRFData.isAvailable()) {
      updateLayerForHour(currentSliderHour);
      return;
    }

    try {
      if (layerLats.length === 0) generateGrid();

      const params = new URLSearchParams({
        latitude:  layerLats.join(','),
        longitude: layerLons.join(','),
        hourly:    'temperature_2m,precipitation,cloud_cover,relative_humidity_2m',
        timezone:  'auto',
        forecast_days: 1,
      });

      const res     = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`);
      const results = await res.json();

      if (!Array.isArray(results)) return;

      layerHourlyData = results;
      updateLayerForHour(currentSliderHour);
    } catch (e) {
      console.warn('Layer data refresh error:', e);
    }
  }

  function updateLayerForHour(hourIndex) {
    if (typeof WRFData !== 'undefined' && WRFData.isAvailable()) {
      if (activeLayer === 'wind') return;
      const url = WRFData.getOverlayUrl(activeLayer, hourIndex);
      const bounds = WRFData.getMeta().bounds;
      if (url && bounds && LayerManager.setRasterOverlay) {
        LayerManager.setRasterOverlay(url, bounds, activeLayer);
      }
      return;
    }

    if (!layerHourlyData) return;

    const data = layerHourlyData.map((r, i) => {
      const h = r.hourly ?? {};
      return {
        lat:      parseFloat(layerLats[i]),
        lon:      parseFloat(layerLons[i]),
        name:     i >= 81 ? BR_CAPITALS[i - 81].name : null,
        temp:     h.temperature_2m?.[hourIndex]          ?? 0,
        rain:     h.precipitation?.[hourIndex]           ?? 0,
        clouds:   h.cloud_cover?.[hourIndex]             ?? 0,
        humidity: h.relative_humidity_2m?.[hourIndex]    ?? 0,
      };
    });

    const gridData   = data.slice(0, 81);
    const citiesData = data.slice(81);

    if (gridData.length)   LayerManager.setData(gridData);
    if (citiesData.length && LayerManager.setCityLabels) LayerManager.setCityLabels(citiesData);
  }


  // ── Load weather at clicked point ──────────────────────────
  async function loadWeatherAt(lat, lon) {
    try {
      const useWrf = typeof WRFData !== 'undefined' && WRFData.isAvailable() && WRFData.hasCoverage(lat, lon);
      const [weatherData, cityName] = await Promise.all([
        useWrf ? WRFData.fetchPointData(lat, lon, currentSliderHour) : WeatherAPI.fetchPoint(lat, lon),
        WeatherAPI.reverseGeocode(lat, lon),
      ]);
      currentWeatherData = weatherData;
      UI.showPopup(weatherData, cityName, lat, lon);
    } catch (e) {
      console.error('Failed to load weather at point:', e);
    }
  }

  // ── Callbacks from UI ──────────────────────────────────────
  function onLayerChange(layer) {
    activeLayer = layer;
    if (layer === 'wind') {
      refreshWindForHour(currentSliderHour);
    } else {
      if (!layerHourlyData) {
        refreshLayerData();
      } else {
        updateLayerForHour(currentSliderHour);
      }
    }
  }

  function onHourChange(hour) {
    currentSliderHour = hour;
    clearTimeout(windRefreshTimer);
    windRefreshTimer = setTimeout(() => {
      if (activeLayer === 'wind') {
        refreshWindForHour(hour);
      } else {
        updateLayerForHour(hour);
      }
    }, 300);
  }

  // ── Utility: debounce ──────────────────────────────────────
  function debounce(fn, delay) {
    let t;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), delay); };
  }

  // ── Expose ─────────────────────────────────────────────────
  return { init, onLayerChange, onHourChange, loadWeatherAt };
})();

// Start when DOM is ready
document.addEventListener('DOMContentLoaded', App.init);
