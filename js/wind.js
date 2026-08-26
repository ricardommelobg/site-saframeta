/* ═══════════════════════════════════════════════════════════
   wind.js — Canvas particle animation engine
   CORRIGIDO: clearRect por frame + trail por histórico de posições
              → mapa visível por baixo das partículas
   ═══════════════════════════════════════════════════════════ */

const WindEngine = (() => {
  let canvas, ctx, map;
  let particles = [];
  let windField = [];
  let animFrame = null;
  let running = false;

  const MAX_PARTICLES = 1500;
  const TRAIL_LENGTH  = 18;   // posições guardadas por partícula
  const PARTICLE_MIN_LIFE = 80;
  const PARTICLE_MAX_LIFE = 140;

  // ── Paleta de cores por velocidade ────────────────────────
  // Otimizada para mix-blend-mode: lighten sobre mapa satélite
  // Cores frias e brilhantes que contrastam com o verde/marrom do terreno
  // 0 km/h = ciano claro | 30 = azul brilhante | 60 = verde néon | 90 = amarelo | 120+ = branco quente
  function speedColor(speed, alpha = 1) {
    const t = Math.min(speed / 100, 1);
    let r, g, b;
    if (t < 0.2) {
      // Ciano → azul elétrico
      r = Math.round(t * 5 * 30);
      g = Math.round(200 + t * 5 * 55);
      b = 255;
    } else if (t < 0.4) {
      // Azul elétrico → verde néon
      const s = (t - 0.2) / 0.2;
      r = Math.round(30 - s * 30);
      g = 255;
      b = Math.round(255 - s * 200);
    } else if (t < 0.65) {
      // Verde néon → amarelo vivo
      const s = (t - 0.4) / 0.25;
      r = Math.round(s * 255);
      g = 255;
      b = Math.round(s * 20);
    } else if (t < 0.85) {
      // Amarelo → laranja
      const s = (t - 0.65) / 0.2;
      r = 255;
      g = Math.round(255 - s * 120);
      b = 0;
    } else {
      // Laranja → branco quente (vento muito forte)
      const s = (t - 0.85) / 0.15;
      r = 255;
      g = Math.round(135 + s * 120);
      b = Math.round(s * 200);
    }
    return `rgba(${r},${g},${b},${alpha})`;
  }

  // ── Interpolação inversa do campo de vento ────────────────
  function sampleWind(px, py) {
    if (!windField.length || !map) return { u: 0, v: 0, speed: 0 };
    let wu = 0, wv = 0, wTotal = 0;
    for (const pt of windField) {
      const pp = map.latLngToContainerPoint([pt.lat, pt.lon]);
      const d  = Math.hypot(pp.x - px, pp.y - py) + 1;
      const w  = 1 / (d * d);
      wu += pt.u * w;
      wv += pt.v * w;
      wTotal += w;
    }
    if (wTotal === 0) return { u: 0, v: 0, speed: 0 };
    const u = wu / wTotal;
    const v = wv / wTotal;
    return { u, v, speed: Math.hypot(u, v) };
  }

  // ── Spawn de partícula com trail vazio ────────────────────
  function spawnParticle() {
    const w = canvas.width, h = canvas.height;
    const x = Math.random() * w;
    const y = Math.random() * h;
    const wind = sampleWind(x, y);
    return {
      x, y,
      trail: [{ x, y }],       // histórico de posições
      age: Math.floor(Math.random() * 40),
      maxAge: PARTICLE_MIN_LIFE + Math.random() * (PARTICLE_MAX_LIFE - PARTICLE_MIN_LIFE),
      u: wind.u, v: wind.v, speed: wind.speed,
    };
  }

  function resizeCanvas() {
    if (!canvas || !map) return;
    const container = map.getContainer();
    canvas.width  = container.offsetWidth;
    canvas.height = container.offsetHeight;
    // Força respawn para nova resolução
    if (particles.length) particles = particles.map(() => spawnParticle());
  }

  function init(leafletMap) {
    canvas = document.getElementById('wind-canvas');
    ctx    = canvas.getContext('2d');
    map    = leafletMap;
    resizeCanvas();
    window.addEventListener('resize', () => resizeCanvas());
  }

  function setWindField(field) {
    windField = field || [];
    particles = Array.from({ length: MAX_PARTICLES }, spawnParticle);
  }

  // ── Frame principal ───────────────────────────────────────
  function step() {
    const w = canvas.width, h = canvas.height;

    // LIMPA o canvas completamente — o mapa Leaflet fica visível por baixo
    ctx.clearRect(0, 0, w, h);

    const scale = 0.13;   // px/frame por km/h

    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      p.age++;

      // Re-amostrar vento a cada 4 frames
      if (p.age % 4 === 0) {
        const wind = sampleWind(p.x, p.y);
        p.u = wind.u; p.v = wind.v; p.speed = wind.speed;
      }

      // Mover
      p.x += p.u * scale;
      p.y += p.v * scale;

      // Guardar no trail (remove o mais antigo)
      p.trail.push({ x: p.x, y: p.y });
      if (p.trail.length > TRAIL_LENGTH) p.trail.shift();

      // Respawn se saiu da tela ou envelheceu
      if (p.x < -5 || p.x > w + 5 || p.y < -5 || p.y > h + 5 || p.age > p.maxAge) {
        particles[i] = spawnParticle();
        continue;
      }

      // Sem vento suficiente → skip de desenho
      if (p.speed < 0.3) continue;

      // ── Desenhar trail como série de segmentos ──────────────
      const tLen = p.trail.length;
      for (let j = 1; j < tLen; j++) {
        // t vai de 0 (mais antigo) a 1 (mais novo)
        const t = j / tLen;

        // Fade-in no começo da vida da partícula
        const lifeFade = Math.min(p.age / 20, 1);
        // Fade-in ao longo do trail
        const trailAlpha = t * t * 0.75 * lifeFade;

        ctx.beginPath();
        ctx.moveTo(p.trail[j - 1].x, p.trail[j - 1].y);
        ctx.lineTo(p.trail[j].x,     p.trail[j].y);
        ctx.strokeStyle = speedColor(p.speed, trailAlpha);
        ctx.lineWidth   = 0.8 + t * (p.speed > 50 ? 0.8 : 0.4);
        ctx.lineCap     = 'round';
        ctx.stroke();
      }
    }
  }

  function loop() {
    if (!running) return;
    step();
    animFrame = requestAnimationFrame(loop);
  }

  function start() {
    if (running) return;
    running = true;
    if (!particles.length) particles = Array.from({ length: MAX_PARTICLES }, spawnParticle);
    loop();
  }

  function stop() {
    running = false;
    if (animFrame) { cancelAnimationFrame(animFrame); animFrame = null; }
  }

  function clear() {
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    particles = [];
  }

  function drawLegend(canvasEl) {
    const c  = canvasEl.getContext('2d');
    const w  = canvasEl.width, h = canvasEl.height;
    const gr = c.createLinearGradient(0, 0, w, 0);
    [0, 20, 40, 60, 80, 100].forEach(spd => {
      gr.addColorStop(spd / 100, speedColor(spd, 1));
    });
    c.fillStyle = gr;
    c.fillRect(0, 0, w, h);
  }

  return { init, setWindField, start, stop, clear, drawLegend, speedColor };
})();
