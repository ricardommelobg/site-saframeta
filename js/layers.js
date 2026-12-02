/* ═══════════════════════════════════════════════════════════
   layers.js — Heatmap georeferenciado com L.imageOverlay
   Restrito ao território brasileiro. IDW em espaço lat/lon.
   ═══════════════════════════════════════════════════════════ */

const LayerManager = (() => {
  let map;
  let currentLayer  = 'wind';
  let imageOverlay  = null;   // L.imageOverlay — posicionado nos limites do Brasil / WRF
  let currentBounds = null;
  let rasterMode    = false;
  let rasterUrl     = null;
  let rasterLayer   = null;
  let rasterBounds  = null;
  let gridData      = [];
  let cityLabelsData= [];
  let tempLabels    = [];

  // ── Limites da América do Sul (rectangle) ─────────────────────────────────────
  const SA_BOUNDS = [[-60, -110], [15, -20]]; // South America bounds
  // No polygon clipping needed for South America view
  // Polygon loading disabled for global view
  // fetch('data/uf/BR_UF_2019.zip')
  //   .then(r => r.arrayBuffer())
  //   .then(buf => shp(buf))
  //   .then(geo => {
  //     const features = geo.type === 'FeatureCollection' ? geo.features : [geo];
  //     const polys = [];
  //     for (const f of features) {
  //       if (f.geometry.type === 'Polygon') {
  //         polys.push(f.geometry.coordinates);
  //       } else if (f.geometry.type === 'MultiPolygon') {
  //         polys.push(...f.geometry.coordinates);
  //       }
  //     }
  //     brazilPolygon = polys;
  //     // Once the polygon data is ready, redraw the current heatmap layer if any
  //     if (typeof currentLayer !== 'undefined' && currentLayer) {
  //       drawHeatmap();
  //     }
  //   })
  //   .catch(err => console.error('Failed to load state shapefile:', err));
  const HEATMAP_W = 200;  // resolução do canvas do heatmap (px)
  const HEATMAP_H = 200;

  // ── Paleta de temperatura ──────────────────────────────────
  function tempToRGB(t) {
    const stops = [
      [-25, [  0,   0, 255, 1.0]], // Azul profundo (muito frio)
      [-10, [  0, 120, 255, 1.0]], // Azul vibrante
      [  0, [  0, 255, 255, 1.0]], // Ciano vibrante
      [ 10, [  0, 255, 100, 1.0]], // Verde-azulado/Menta brilhante
      [ 18, [150, 255,   0, 0.6]], // Verde-limão vibrante
      [ 25, [255, 255,   0, 0.25]], // Amarelo puro vibrante (25% opacidade)
      [ 32, [255, 120,   0, 0.6]], // Laranja puro vibrante
      [ 40, [255,   0,   0, 1.0]], // Vermelho puro vibrante
      [ 50, [150,   0, 100, 1.0]], // Vermelho escuro/Magenta (extremo calor)
    ];
    for (let i = 1; i < stops.length; i++) {
      const [t0, c0] = stops[i - 1];
      const [t1, c1] = stops[i];
      if (t <= t1) {
        const s = (t - t0) / (t1 - t0);
        const a0 = c0[3] !== undefined ? c0[3] : 1;
        const a1 = c1[3] !== undefined ? c1[3] : 1;
        return [
          Math.round(c0[0] + s * (c1[0] - c0[0])),
          Math.round(c0[1] + s * (c1[1] - c0[1])),
          Math.round(c0[2] + s * (c1[2] - c0[2])),
          a0 + s * (a1 - a0)
        ];
      }
    }
    const lastC = stops[stops.length - 1][1];
    return [lastC[0], lastC[1], lastC[2], lastC[3] !== undefined ? lastC[3] : 1];
  }

  const scales = {
    rain: {
      toRGB: v => {
        const stops = [
          [ 0, [ 56, 189, 248]],
          [ 5, [ 37,  99, 235]],
          [15, [124,  58, 237]],
          [30, [219,  39, 119]],
        ];
        const val = Math.min(Math.max(v, 0), 30);
        for (let i = 1; i < stops.length; i++) {
          const [t0, c0] = stops[i - 1];
          const [t1, c1] = stops[i];
          if (val <= t1 || i === stops.length - 1) {
            const s = (val - t0) / (t1 - t0);
            return [
              Math.round(c0[0] + s * (c1[0] - c0[0])),
              Math.round(c0[1] + s * (c1[1] - c0[1])),
              Math.round(c0[2] + s * (c1[2] - c0[2])),
            ];
          }
        }
      },
      alpha: 220, label: 'mm/h', min: 0, max: 30,
    },
    clouds: {
      toRGB: v => {
        const t = Math.min(v / 100, 1);
        return [Math.round(120 + t * 80), Math.round(130 + t * 80), Math.round(150 + t * 80)];
      },
      alpha: 180, label: '%', min: 0, max: 100,
    },
    humidity: {
      toRGB: v => {
        const stops = [
          [  0, [255,  50,   0]], // 0%: Vermelho/Laranja vibrante (muito seco)
          [ 20, [255, 200,   0]], // 20%: Amarelo vibrante
          [ 40, [255, 255, 200]], // 40%: Amarelo muito claro (neutro)
          [ 60, [  0, 255, 255]], // 60%: Ciano vibrante (começando a umidade)
          [ 80, [  0, 100, 255]], // 80%: Azul vibrante
          [100, [100,   0, 255]], // 100%: Roxo/Índigo intenso (saturado)
        ];
        let val = Math.min(Math.max(v, 0), 100);
        for (let i = 1; i < stops.length; i++) {
          const [t0, c0] = stops[i - 1];
          const [t1, c1] = stops[i];
          if (val <= t1 || i === stops.length - 1) {
            const s = (val - t0) / (t1 - t0);
            return [
              Math.round(c0[0] + s * (c1[0] - c0[0])),
              Math.round(c0[1] + s * (c1[1] - c0[1])),
              Math.round(c0[2] + s * (c1[2] - c0[2]))
            ];
          }
        }
      },
      alpha: 215, label: '%', min: 0, max: 100,
    },
  };

  // Rain layerGroup – holds cloud markers
  let rainLayerGroup = null;

  // Initialize rain layerGroup after map init
  function initRainLayer() {
    if (!rainLayerGroup && map) {
      rainLayerGroup = L.layerGroup().addTo(map);
    }
  }

  // Render clouds with animated raindrops for rain data
  function renderRain() {
    if (!map || !gridData.length) return;
    initRainLayer();
    rainLayerGroup.clearLayers();
    const rainThreshold = 0.1; // mm/h to display
    gridData.forEach(pt => {
      const rainVal = pt.rain ?? 0;
      if (rainVal > rainThreshold) {
        const icon = L.divIcon({
          className: 'cloud-marker',
          html: `<div style="font-size: 32px; filter: drop-shadow(0px 2px 4px rgba(0,0,0,0.5)); text-align: center; line-height: 1;">🌧️</div>`,
          iconSize: [40, 40],
          iconAnchor: [20, 20],
        });
        L.marker([pt.lat, pt.lon], { icon }).addTo(rainLayerGroup);
      }
    });
  }

  // Clouds layerGroup – holds cloud markers
  let cloudsLayerGroup = null;

  function initCloudsLayer() {
    if (!cloudsLayerGroup && map) {
      cloudsLayerGroup = L.layerGroup().addTo(map);
    }
  }

  function renderClouds() {
    if (!map || !gridData.length) return;
    initCloudsLayer();
    cloudsLayerGroup.clearLayers();
    const cloudsThreshold = 20; // % to display
    gridData.forEach(pt => {
      const cloudsVal = pt.clouds ?? 0;
      if (cloudsVal > cloudsThreshold) {
        const icon = L.divIcon({
          className: 'cloud-marker',
          html: `<div style="font-size: 32px; filter: drop-shadow(0px 2px 4px rgba(0,0,0,0.5)); text-align: center; line-height: 1;">☁️</div>`,
          iconSize: [40, 40],
          iconAnchor: [20, 20],
        });
        L.marker([pt.lat, pt.lon], { icon }).addTo(cloudsLayerGroup);
      }
    });
  }

  // ── Inicialização ──────────────────────────────────────────
  function init(leafletMap) {
    map = leafletMap;
  }

  // ── Troca de camada ────────────────────────────────────────
  function setLayer(layerName) {
    currentLayer = layerName;
    updateLegend(layerName);

    if (layerName === 'wind') {
      if (imageOverlay) imageOverlay.setOpacity(0);
      removeLabels();
      WindEngine.start();
      return;
    }
    
    // Clear rain and clouds layers if changing away from them
    if (currentLayer !== 'rain' && rainLayerGroup) rainLayerGroup.clearLayers();
    if (currentLayer !== 'clouds' && cloudsLayerGroup) cloudsLayerGroup.clearLayers();

    WindEngine.stop();
    WindEngine.clear();

    if (rasterMode) {
      if (rasterLayer === layerName && rasterUrl && rasterBounds) {
        applyImageOverlay(rasterUrl, rasterBounds, 0.85);
      }
      if (layerName === 'temperature') showLabels();
      else removeLabels();
      return;
    }

    if (gridData.length) {
      if (layerName === 'rain') {
        if (imageOverlay) imageOverlay.setOpacity(0);
        renderRain();
      } else if (layerName === 'clouds') {
        if (imageOverlay) imageOverlay.setOpacity(0);
        renderClouds();
      } else {
        drawHeatmap();
        if (layerName === 'temperature') showLabels();
      }
    } else {
      // Ainda sem dados — dispara carregamento
      if (typeof App !== 'undefined') App.onLayerChange(layerName);
    }
  }

  function applyImageOverlay(url, bounds, opacity = 0.85) {
    if (!map) return;
    const boundsChanged = !currentBounds ||
      JSON.stringify(currentBounds) !== JSON.stringify(bounds);

    if (imageOverlay && !boundsChanged) {
      imageOverlay.setUrl(url);
      imageOverlay.setOpacity(opacity);
    } else {
      if (imageOverlay) map.removeLayer(imageOverlay);
      currentBounds = bounds;
      imageOverlay = L.imageOverlay(url, bounds, {
        opacity,
        zIndex: 300,
        interactive: false,
        crossOrigin: true,
      }).addTo(map);
    }
  }

  function setRasterOverlay(url, bounds, layerName) {
    rasterMode = Boolean(url);
    rasterUrl = url;
    rasterLayer = layerName || currentLayer;
    rasterBounds = bounds;
    if (layerName) currentLayer = layerName;

    if (rainLayerGroup) rainLayerGroup.clearLayers();
    if (cloudsLayerGroup) cloudsLayerGroup.clearLayers();

    if (currentLayer === 'wind' || !url) {
      if (imageOverlay) imageOverlay.setOpacity(0);
      removeLabels();
      return;
    }

    WindEngine.stop();
    WindEngine.clear();
    applyImageOverlay(url, bounds, 0.85);
    if (currentLayer === 'temperature') showLabels();
    else removeLabels();
  }

  // ── Dados do grid vêm do app.js ────────────────────────────
  function setData(data) {
    rasterMode = false;
    gridData = data || [];
    if (currentLayer !== 'wind' && gridData.length) {
      if (currentLayer === 'rain') {
        if (imageOverlay) imageOverlay.setOpacity(0);
        renderRain();
      } else if (currentLayer === 'clouds') {
        if (imageOverlay) imageOverlay.setOpacity(0);
        renderClouds();
      } else {
        drawHeatmap();
        if (currentLayer === 'temperature') showLabels();
      }
    }
  }

  function setCityLabels(data) {
    cityLabelsData = data || [];
    if (currentLayer === 'temperature') showLabels();
  }

  // ── Renderização do Heatmap ────────────────────────────────
  // Usa L.imageOverlay georeferenciado nos limites do Brasil.
  // IDW (Inverse Distance Weighting) computado em espaço lat/lon.
  function drawHeatmap() {
    if (!map || !gridData.length) return;

    const valueKey = {
      temperature: 'temp',
      rain:        'rain',
      clouds:      'clouds',
      humidity:    'humidity',
    }[currentLayer];

    const toRGB = currentLayer === 'temperature'
      ? tempToRGB
      : scales[currentLayer]?.toRGB;

    const alpha = currentLayer === 'temperature'
      ? 240
      : (scales[currentLayer]?.alpha ?? 180);

    if (!toRGB) return;

    const [[swLat, swLon], [neLat, neLon]] = SA_BOUNDS;
    const latRange = neLat - swLat;
    const lonRange = neLon - swLon;

    // Canvas off-screen para renderização do IDW
    const canvas = document.createElement('canvas');
    canvas.width  = HEATMAP_W;
    canvas.height = HEATMAP_H;
    const ctx = canvas.getContext('2d');
    const imgData = ctx.createImageData(HEATMAP_W, HEATMAP_H);
    const d = imgData.data;

    // Helper: point-in-polygon test (ray casting) for a single ring
    function pointInRing(lat, lon, ring) {
      let inside = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i]; // note GeoJSON [lon, lat] order
        const [xj, yj] = ring[j];
        const intersect = ((yi > lat) !== (yj > lat)) &&
          (lon < (xj - xi) * (lat - yi) / (yj - yi) + xi);
        if (intersect) inside = !inside;
      }
      return inside;
    }

    // Test if point is inside any of the loaded Brazil polygons
    function pointInWorld(lat, lon) {
        // For global view, always true
        return true;
      }

    // Para cada pixel do canvas, calcula a coordenada lat/lon
    // correspondente e interpola a temperatura por IDW
    for (let j = 0; j < HEATMAP_H; j++) {
      // j=0 → neLat (topo), j=HEATMAP_H-1 → swLat (base)
      const lat = neLat - (j / HEATMAP_H) * latRange;

      for (let i = 0; i < HEATMAP_W; i++) {
        const lon = swLon + (i / HEATMAP_W) * lonRange;

        // Check if the pixel lies within Brazil polygon before computing IDW
        // No clipping needed for global view; include all pixels

        // IDW: w = 1 / distância² em graus
        let wSum = 0, vSum = 0;
        for (const pt of gridData) {
          const dlat = lat - pt.lat;
          const dlon = lon - pt.lon;
          const distSq = dlat * dlat + dlon * dlon;
          const w = 1 / (distSq + 0.01); // 0.01 evita divisão por zero
          wSum += w;
          vSum += (pt[valueKey] ?? 0) * w;
        }

        const value = wSum > 0 ? vSum / wSum : 0;
        const colorData = toRGB(value);
        const r = colorData[0], g = colorData[1], b = colorData[2];
        const aMult = colorData[3] !== undefined ? colorData[3] : 1;
        const idx = (j * HEATMAP_W + i) * 4;
        d[idx]     = r;
        d[idx + 1] = g;
        d[idx + 2] = b;
        d[idx + 3] = Math.round(alpha * aMult);
      }
    }

    ctx.putImageData(imgData, 0, 0);
    const dataUrl = canvas.toDataURL();

    applyImageOverlay(dataUrl, SA_BOUNDS, 0.8);
  }

  // ── Labels das cidades ─────────────────────────────────────
  function showLabels() {
    removeLabels();
    if (!cityLabelsData.length) return;

    cityLabelsData.forEach(pt => {
      if (!pt.name) return;

      const icon = L.divIcon({
        html: `<div style="
          background: rgba(0,0,0,0.62);
          padding: 2px 8px;
          border-radius: 4px;
          color: #fff;
          font-size: 11px;
          font-family: Inter, sans-serif;
          font-weight: 500;
          white-space: nowrap;
          box-shadow: 0 1px 4px rgba(0,0,0,0.4);
          cursor: pointer;
        ">${pt.name}</div>`,
        className:  '',
        iconSize:   [110, 22],
        iconAnchor: [55, 11],
      });

      const marker = L.marker([pt.lat, pt.lon], { icon, interactive: true }).addTo(map);
      marker.on('click', () => {
        if (typeof MapController !== 'undefined') MapController.setClickMarker(pt.lat, pt.lon);
        if (typeof App !== 'undefined') App.loadWeatherAt(pt.lat, pt.lon);
      });
      tempLabels.push(marker);
    });
  }

  function removeLabels() {
    tempLabels.forEach(m => map.removeLayer(m));
    tempLabels = [];
  }

  // ── Legenda ────────────────────────────────────────────────
  function updateLegend(layerName) {
    const lc = document.getElementById('legend-canvas');
    const ll = document.getElementById('legend-labels');
    const lu = document.getElementById('legend-unit');
    if (!lc) return;
    const ctx2 = lc.getContext('2d');
    const w = lc.width, h = lc.height;

    if (layerName === 'wind') {
      WindEngine.drawLegend(lc);
      ll.innerHTML = '<span>0</span><span>100+</span>';
      lu.textContent = 'km/h';
      return;
    }

    if (layerName === 'temperature') {
      const grad = ctx2.createLinearGradient(0, 0, w, 0);
      const stops2 = [[-25,0],[-10,.2],[0,.33],[10,.47],[18,.57],[25,.66],[32,.79],[40,.93],[50,1]];
      stops2.forEach(([t, pos]) => {
        const [r, g, b] = tempToRGB(t);
        grad.addColorStop(pos, `rgb(${r},${g},${b})`);
      });
      ctx2.fillStyle = grad;
      ctx2.fillRect(0, 0, w, h);
      ll.innerHTML = '<span>-25°</span><span>45°</span>';
      lu.textContent = '°C';
    } else {
      const sc = scales[layerName];
      if (!sc) return;
      const grad = ctx2.createLinearGradient(0, 0, w, 0);
      for (let i = 0; i <= 10; i++) {
        const v = sc.min + (sc.max - sc.min) * (i / 10);
        const [r, g, b] = sc.toRGB(v);
        grad.addColorStop(i / 10, `rgb(${r},${g},${b})`);
      }
      ctx2.fillStyle = grad;
      ctx2.fillRect(0, 0, w, h);
      ll.innerHTML = `<span>${sc.min}</span><span>${sc.max}</span>`;
      lu.textContent = sc.label;
    }
  }

  return { init, setLayer, setData, setRasterOverlay, setCityLabels };
})();
