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

    // 6. Map event: mousemove / mouseout → coordenadas + temperatura sob o cursor
    map.on('mousemove', (e) => {
      UI.updateCoords(e.latlng.lat, e.latlng.lng);
      let sample = null;
      if (typeof WRFData !== 'undefined' && WRFData.isAvailable()) {
        sample = WRFData.sampleCached(currentSliderHour, e.latlng.lat, e.latlng.lng);
        if (!sample && WRFData.hasCoverage(e.latlng.lat, e.latlng.lng)) {
          WRFData.loadHourGrid(currentSliderHour).catch(() => {});
        }
      } else if (layerHourlyData && layerLats.length) {
        sample = sampleFallbackTemp(e.latlng.lat, e.latlng.lng, currentSliderHour);
      }
      if (UI.updateHoverWeather) UI.updateHoverWeather(sample, activeLayer, e.containerPoint);
    });
    map.on('mouseout', () => {
      if (UI.hideHoverWeather) UI.hideHoverWeather();
    });

    // 7. Map event: moveend → atualiza vento
    map.on('moveend', debounce(() => {
      refreshWindField();
    }, 500));

    // 7.5 Verifica se há dados locais ingeridos do CPTEC WRF 07km
    const hasWrf = typeof WRFData !== 'undefined' ? await WRFData.init() : false;
    if (hasWrf) {
      const meta = WRFData.getMeta();
      console.info(`[SafraMeta] Fonte ativa: ${meta.source} (rodada ${meta.run_utc})`);
      WRFData.loadHourGrid(currentSliderHour).catch(() => {});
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
      if (activeLayer !== 'wind' || hourIndex !== currentSliderHour) return;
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
  }

  async function refreshLayerData() {
    if (typeof WRFData !== 'undefined' && WRFData.isAvailable()) {
      updateLayerForHour(currentSliderHour);
      return;
    }

    const requestedHour = currentSliderHour;
    const requestedLayer = activeLayer;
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
      if (activeLayer !== requestedLayer || currentSliderHour !== requestedHour) return;

      layerHourlyData = results;
      updateLayerForHour(currentSliderHour);
    } catch (e) {
      console.warn('Layer data refresh error:', e);
    }
  }

  function sampleFallbackTemp(lat, lon, hourIndex) {
    let wSum = 0, vSum = 0;
    for (let i = 0; i < layerHourlyData.length; i++) {
      const t = layerHourlyData[i]?.hourly?.temperature_2m?.[hourIndex];
      if (t === undefined || t === null) continue;
      const dlat = lat - parseFloat(layerLats[i]);
      const dlon = lon - parseFloat(layerLons[i]);
      const w = 1 / (dlat * dlat + dlon * dlon + 0.01);
      wSum += w;
      vSum += t * w;
    }
    return wSum > 0 ? { temp: vSum / wSum } : null;
  }

  function updateLayerForHour(hourIndex) {
    if (typeof WRFData !== 'undefined' && WRFData.isAvailable()) {
      // Pré-carrega o grid binário para hover e cliques instantâneos
      WRFData.loadHourGrid(hourIndex).catch(() => {});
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
        temp:     h.temperature_2m?.[hourIndex]          ?? 0,
        rain:     h.precipitation?.[hourIndex]           ?? 0,
        clouds:   h.cloud_cover?.[hourIndex]             ?? 0,
        humidity: h.relative_humidity_2m?.[hourIndex]    ?? 0,
      };
    });

    if (data.length) LayerManager.setData(data);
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
    if (layer !== 'temperature' && UI.hideHoverWeather) {
      UI.hideHoverWeather();
    }
    if (layer === 'wind') {
      refreshWindForHour(currentSliderHour);
    } else if (typeof WRFData !== 'undefined' && WRFData.isAvailable()) {
      updateLayerForHour(currentSliderHour);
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
