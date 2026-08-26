/* ═══════════════════════════════════════════════════════════
   ui.js — UI controls: sidebar, time slider, search, popup
   ═══════════════════════════════════════════════════════════ */

const UI = (() => {
  let playInterval = null;
  let isPlaying = false;
  let currentHour = 0;
  let hourlyTimes = [];

  // ── Popup ─────────────────────────────────────────────────
  function showPopup(data, city, lat, lon) {
    const popup = document.getElementById('weather-popup');
    popup.classList.remove('hidden');

    document.getElementById('popup-city').textContent = city;
    document.getElementById('popup-coords').textContent =
      `${lat.toFixed(3)}°  ${lon.toFixed(3)}°`;
    document.getElementById('popup-temp-big').textContent =
      data.current?.temperature_2m !== undefined
        ? Math.round(data.current.temperature_2m)
        : '--';

    const c = data.current ?? {};
    document.getElementById('popup-wind').textContent =
      c.wind_speed_10m !== undefined ? `${Math.round(c.wind_speed_10m)} km/h` : '--';
    document.getElementById('popup-wind-dir').textContent =
      c.wind_direction_10m !== undefined
        ? WeatherAPI.degToCompass(c.wind_direction_10m)
        : '--';
    document.getElementById('popup-humidity').textContent =
      c.relative_humidity_2m !== undefined ? `${c.relative_humidity_2m}%` : '--';
    document.getElementById('popup-rain').textContent =
      c.precipitation !== undefined ? `${c.precipitation} mm` : '--';
    document.getElementById('popup-feels').textContent =
      c.apparent_temperature !== undefined
        ? `${Math.round(c.apparent_temperature)}°C`
        : '--';
    document.getElementById('popup-vis').textContent =
      c.visibility !== undefined
        ? c.visibility >= 1000
          ? `${(c.visibility / 1000).toFixed(0)} km`
          : `${c.visibility} m`
        : '--';

    // Update sidebar pills
    document.getElementById('val-wind').textContent =
      c.wind_speed_10m !== undefined ? `${Math.round(c.wind_speed_10m)}` : '--';
    document.getElementById('val-temp').textContent =
      c.temperature_2m !== undefined ? `${Math.round(c.temperature_2m)}°C` : '--';
    document.getElementById('val-rain').textContent =
      c.precipitation !== undefined ? `${c.precipitation} mm` : '--';

    // Hourly mini forecast
    renderHourlyForecast(data.hourly, data.hourly_units);
  }

  function hidePopup() {
    document.getElementById('weather-popup').classList.add('hidden');
    MapController.removeClickMarker();
  }

  function renderHourlyForecast(hourly, units) {
    const container = document.getElementById('popup-forecast');
    if (!hourly || !hourly.time) { container.innerHTML = ''; return; }

    hourlyTimes = hourly.time;
    container.innerHTML = '';

    // Show next 12 hours starting from current hour
    const now = new Date();
    const startIdx = Math.max(0, now.getHours() - 1);
    const endIdx   = Math.min(startIdx + 12, hourly.time.length);

    for (let i = startIdx; i < endIdx; i++) {
      const timeStr = hourly.time[i];
      const hour = new Date(timeStr).getHours();
      const temp = hourly.temperature_2m?.[i] ?? '--';
      const prec = hourly.precipitation?.[i] ?? 0;
      const emoji = prec > 2 ? '🌧️' : prec > 0 ? '🌦️' : '☀️';

      const item = document.createElement('div');
      item.className = 'forecast-item';
      item.dataset.hourIdx = i;
      item.innerHTML = `
        <span class="forecast-hour">${String(hour).padStart(2,'0')}h</span>
        <span class="forecast-icon">${emoji}</span>
        <span class="forecast-temp">${Math.round(temp)}°</span>
      `;
      item.addEventListener('click', () => {
        document.querySelectorAll('.forecast-item').forEach(el => el.classList.remove('active'));
        item.classList.add('active');
        setTimeHour(i);
      });
      container.appendChild(item);
    }

    // Mark first item active
    container.firstChild?.classList.add('active');
  }

  // ── Layer buttons ──────────────────────────────────────────
  function initLayerButtons() {
    document.querySelectorAll('.layer-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.layer-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const layer = btn.dataset.layer;
        LayerManager.setLayer(layer);
        App.onLayerChange(layer);
      });
    });
  }

  // ── Time Slider ────────────────────────────────────────────
  function initTimeSlider() {
    const slider = document.getElementById('time-slider');
    const labels = document.getElementById('time-labels');

    // Create 24-hour labels
    labels.innerHTML = '';
    for (let h = 0; h < 24; h += 4) {
      const span = document.createElement('span');
      span.textContent = `${String(h).padStart(2,'0')}h`;
      labels.appendChild(span);
    }

    // Sync slider visuals
    slider.addEventListener('input', () => {
      const hour = parseInt(slider.value, 10);
      updateSliderTrack(slider);
      setTimeHour(hour);
    });

    // Initialize
    const nowHour = new Date().getHours();
    slider.value = nowHour;
    updateSliderTrack(slider);
    updateTimeDisplay(nowHour);
    currentHour = nowHour;
  }

  function setTimeHour(hour) {
    currentHour = hour;
    const slider = document.getElementById('time-slider');
    slider.value = hour;
    updateSliderTrack(slider);
    updateTimeDisplay(hour);
    App.onHourChange(hour);
  }

  function updateSliderTrack(slider) {
    const pct = ((slider.value - slider.min) / (slider.max - slider.min)) * 100;
    slider.style.setProperty('--pct', `${pct}%`);
  }

  function updateTimeDisplay(hour) {
    const now = new Date();
    now.setHours(hour, 0, 0, 0);
    document.getElementById('time-display-hour').textContent =
      `${String(hour).padStart(2,'0')}:00`;
    document.getElementById('time-display-date').textContent =
      now.toLocaleDateString('pt-BR', { weekday: 'short', day: 'numeric', month: 'short' });
  }

  // Play/Pause animation
  function initPlayButton() {
    const btn = document.getElementById('btn-play');
    btn.addEventListener('click', () => {
      if (isPlaying) {
        stopPlay();
      } else {
        startPlay();
      }
    });
  }

  function startPlay() {
    isPlaying = true;
    document.getElementById('play-icon').classList.add('hidden');
    document.getElementById('pause-icon').classList.remove('hidden');
    playInterval = setInterval(() => {
      const next = (currentHour + 1) % 24;
      setTimeHour(next);
    }, 1200);
  }

  function stopPlay() {
    isPlaying = false;
    document.getElementById('play-icon').classList.remove('hidden');
    document.getElementById('pause-icon').classList.add('hidden');
    clearInterval(playInterval);
  }

  // ── Search ─────────────────────────────────────────────────
  function initSearch() {
    const input   = document.getElementById('search-input');
    const results = document.getElementById('search-results');
    let debounce  = null;

    input.addEventListener('input', () => {
      clearTimeout(debounce);
      const q = input.value.trim();
      if (q.length < 3) { results.classList.add('hidden'); return; }
      debounce = setTimeout(() => doSearch(q), 400);
    });

    document.addEventListener('click', e => {
      if (!e.target.closest('#search-wrapper')) results.classList.add('hidden');
    });
  }

  async function doSearch(query) {
    const results = document.getElementById('search-results');
    results.innerHTML = '<div class="search-result-item"><span>Buscando...</span></div>';
    results.classList.remove('hidden');

    try {
      const data = await WeatherAPI.searchPlace(query);
      if (!data.length) {
        results.innerHTML = '<div class="search-result-item">Nenhum resultado</div>';
        return;
      }
      results.innerHTML = '';
      data.slice(0, 5).forEach(item => {
        const div = document.createElement('div');
        div.className = 'search-result-item';
        div.innerHTML = `<span class="result-icon">📍</span>${item.display_name.split(',').slice(0,3).join(', ')}`;
        div.addEventListener('click', () => {
          results.classList.add('hidden');
          document.getElementById('search-input').value = item.display_name.split(',')[0];
          const lat = parseFloat(item.lat), lon = parseFloat(item.lon);
          MapController.flyTo(lat, lon, 8);
          App.loadWeatherAt(lat, lon);
        });
        results.appendChild(div);
      });
    } catch {
      results.innerHTML = '<div class="search-result-item">Erro na busca</div>';
    }
  }

  // ── Coordinates display ────────────────────────────────────
  function updateCoords(lat, lng) {
    const latStr = `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'}`;
    const lonStr = `${Math.abs(lng).toFixed(2)}°${lng >= 0 ? 'E' : 'W'}`;
    document.getElementById('coord-lat').textContent = latStr;
    document.getElementById('coord-lon').textContent = lonStr;
  }

  // ── Loading ────────────────────────────────────────────────
  function hideLoading() {
    const overlay = document.getElementById('loading-overlay');
    overlay.classList.add('fade-out');
    setTimeout(() => overlay.style.display = 'none', 700);
  }

  // ── Popup close ────────────────────────────────────────────
  function initPopupClose() {
    document.getElementById('popup-close').addEventListener('click', hidePopup);
  }

  // ── Locate button ──────────────────────────────────────────
  function initLocateButton() {
    document.getElementById('btn-locate').addEventListener('click', () => {
      if (!navigator.geolocation) return;
      navigator.geolocation.getCurrentPosition(pos => {
        const { latitude: lat, longitude: lon } = pos.coords;
        MapController.flyTo(lat, lon, 9);
        App.loadWeatherAt(lat, lon);
      }, err => {
        console.warn('Geolocation denied', err);
      });
    });
  }

  function init() {
    initLayerButtons();
    initTimeSlider();
    initPlayButton();
    initSearch();
    initPopupClose();
    initLocateButton();

    // Init wind legend
    const legendCanvas = document.getElementById('legend-canvas');
    WindEngine.drawLegend(legendCanvas);
  }

  return { init, showPopup, hidePopup, updateCoords, hideLoading, setTimeHour };
})();
