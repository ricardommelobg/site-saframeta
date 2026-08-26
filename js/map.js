/* ═══════════════════════════════════════════════════════════
   map.js — Leaflet map com tiles de satélite (ESRI / Google-like)
             Sem API key — ESRI World Imagery é gratuito
   ═══════════════════════════════════════════════════════════ */

const MapController = (() => {
  let map;
  let clickMarker = null;

  // ── Provedores de tiles ───────────────────────────────────
  // ESRI World Imagery = satélite igual ao Google Maps, gratuito
  const TILE_SATELLITE = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

  // Camada de rótulos (cidades, países, rodovias) sobre o satélite
  const TILE_LABELS = 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}';

  // Fallback: mapa de ruas estilizado (sem satélite, mas sempre disponível)
  const TILE_STREETS_FALLBACK = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
  const SA_BOUNDS = [[-60, -110], [15, -20]];

  function init() {
    map = L.map('map', {
      center:             [-15, -60],   // South America center
      zoom:               5,
      zoomControl:        true,
      attributionControl: false,
      preferCanvas:       true,
      maxBounds:          SA_BOUNDS,
      maxBoundsViscosity: 1.0,
    });

    map.zoomControl.setPosition('bottomright');

    // Base: satélite ESRI
const satellite = L.tileLayer(TILE_SATELLITE, {
  maxZoom: 19,
  attribution: 'Tiles © Esri — Source: Esri, Maxar, GeoEye, Earthstar Geographics',
  errorTileUrl: 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==',
  keepBuffer: 4,
  bounds: SA_BOUNDS,
  noWrap: true,
});
    // Rótulos sobre o satélite (cidades, fronteiras, vias)
    const labels = L.tileLayer(TILE_LABELS, {
      maxZoom:      19,
      opacity:      0.85,
      errorTileUrl: 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==',
      bounds:       SA_BOUNDS,
    });

    satellite.addTo(map);
    labels.addTo(map);

    // Se satélite falhar, cai para OSM
    satellite.on('tileerror', () => {
      if (!map.hasLayer(L.tileLayer(TILE_STREETS_FALLBACK))) {
        L.tileLayer(TILE_STREETS_FALLBACK, { maxZoom: 19, subdomains: 'abc' }).addTo(map);
        satellite.removeFrom(map);
        labels.removeFrom(map);
      }
    });

    return map;
  }

  function getMap() { return map; }

  function flyTo(lat, lng, zoom = 10) {
    map.flyTo([lat, lng], zoom, { duration: 1.4, easeLinearity: 0.25 });
  }

  function setClickMarker(lat, lng) {
    if (clickMarker) map.removeLayer(clickMarker);
    const icon = L.divIcon({
      html:       `<div class="click-marker-dot"><div class="click-marker-ring"></div></div>`,
      className:  '',
      iconSize:   [24, 24],
      iconAnchor: [12, 12],
    });
    clickMarker = L.marker([lat, lng], { icon }).addTo(map);
  }

  function removeClickMarker() {
    if (clickMarker) { map.removeLayer(clickMarker); clickMarker = null; }
  }

  return { init, getMap, flyTo, setClickMarker, removeClickMarker };
})();
