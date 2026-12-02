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
  let imageOverlayUrl = null;
  let gridData      = [];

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

  // ── Paleta de temperatura (alto contraste para clima brasileiro) ──
  function tempToRGB(t) {
    const stops = [
      [-10, [  0,  70, 255, 0.85]], // Azul profundo
      [  0, [  0, 180, 255, 0.80]], // Azul celeste
      [ 10, [ 34, 211, 238, 0.72]], // Ciano
      [ 16, [ 52, 211, 153, 0.68]], // Verde-menta
      [ 22, [163, 230,  53, 0.68]], // Verde-limão
      [ 27, [250, 204,  21, 0.72]], // Amarelo ouro
      [ 32, [249, 115,  22, 0.78]], // Laranja vibrante
      [ 37, [239,  68,  68, 0.85]], // Vermelho
      [ 45, [153,  27,  80, 0.92]], // Magenta escuro
    ];
    if (t <= stops[0][0]) return stops[0][1];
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

  function clearMarkerLayers() {
    if (rainLayerGroup) rainLayerGroup.clearLayers();
    if (cloudsLayerGroup) cloudsLayerGroup.clearLayers();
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
    updateLegend(currentLayer);
  }

  // ── Troca de camada ────────────────────────────────────────
  function setLayer(layerName) {
    currentLayer = layerName;
    updateLegend(layerName);
    clearMarkerLayers();

    if (layerName === 'wind') {
      if (imageOverlay) imageOverlay.setOpacity(0);
      WindEngine.start();
      return;
    }

    WindEngine.stop();
    WindEngine.clear();

    if (rasterMode) {
      if (rasterLayer === layerName && rasterUrl && rasterBounds) {
        applyImageOverlay(rasterUrl, rasterBounds, 0.85);
      } else if (imageOverlay) {
        imageOverlay.setOpacity(0);
      }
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

    if (imageOverlay && !boundsChanged && imageOverlayUrl === url) {
      imageOverlay.setUrl(url);
      imageOverlay.setOpacity(opacity);
    } else {
      if (imageOverlay) map.removeLayer(imageOverlay);
      currentBounds = bounds;
      imageOverlayUrl = url;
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
      return;
    }

    WindEngine.stop();
    WindEngine.clear();
    applyImageOverlay(url, bounds, 0.85);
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
      }
    }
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

  // ── Legenda ────────────────────────────────────────────────
  function renderLegendLabels(container, min, max, step, format = value => String(value)) {
    const ticks = [];
    for (let value = min; value < max; value += step) ticks.push(value);
    ticks.push(max);
    container.replaceChildren();

    ticks.forEach((value, index) => {
      const label = document.createElement('span');
      label.textContent = format(value);
      label.style.left = `${((value - min) / (max - min)) * 100}%`;
      if (index === 0) label.classList.add('first');
      if (index === ticks.length - 1) label.classList.add('last');
      container.appendChild(label);
    });
  }

  function updateLegend(layerName) {
    const lc = document.getElementById('legend-canvas');
    const ll = document.getElementById('legend-labels');
    const lu = document.getElementById('legend-unit');
    if (!lc) return;
    const ctx2 = lc.getContext('2d');
    const w = lc.width, h = lc.height;

    if (layerName === 'wind') {
      WindEngine.drawLegend(lc);
      renderLegendLabels(ll, 0, 100, 10);
      lu.textContent = 'km/h';
      return;
    }

    if (layerName === 'temperature') {
      const grad = ctx2.createLinearGradient(0, 0, w, 0);
      const stops2 = [[-10,0],[0,0.18],[10,0.36],[16,0.47],[22,0.58],[27,0.67],[32,0.76],[37,0.85],[45,1]];
      stops2.forEach(([t, pos]) => {
        const [r, g, b] = tempToRGB(t);
        grad.addColorStop(pos, `rgb(${r},${g},${b})`);
      });
      ctx2.fillStyle = grad;
      ctx2.fillRect(0, 0, w, h);
      renderLegendLabels(ll, -10, 45, 10, value => `${value}°`);
      lu.textContent = '°C (clique no mapa)';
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
      renderLegendLabels(ll, sc.min, sc.max, 10);
      lu.textContent = sc.label;
    }
  }

  return { init, setLayer, setData, setRasterOverlay };
})();
