#!/usr/bin/env python3
"""
Ingestão do modelo regional WRF 7 km do CPTEC/INPE para o site SafraMeta.

Baixa apenas as variáveis de superfície necessárias usando o índice .inv
e requisições HTTP Range (reduzindo ~190 MB/hora para ~3.5 MB/hora),
gera overlays PNG na resolução nativa (1019 x 1081, ~7 km) e um grid
compacto binário (gzip) para consultas pontuais e campo de vento.
"""

import argparse
import concurrent.futures
import gzip
import json
import os
import re
import sys
import tempfile
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
from PIL import Image
import pygrib

BASE_URL = "https://dataserver.cptec.inpe.br/dataserver_modelos/wrf/ams_07km/brutos"
BRT = timezone(timedelta(hours=-3))

# Variáveis de superfície extraídas do arquivo GRIB2 via .inv
TARGET_VARS = {
    ("TMP", "2 m above ground"),
    ("RH", "2 m above ground"),
    ("UGRD", "10 m above ground"),
    ("VGRD", "10 m above ground"),
    ("APCP", "surface"),
    ("TCDC", "entire atmosphere (considered as a single layer)"),
    ("VIS", "surface"),
}

# Paletas de alta legibilidade para o clima brasileiro (idênticas a js/layers.js)
TEMP_STOPS = [
    (-10.0, (0, 70, 255, 0.85)),
    (0.0, (0, 180, 255, 0.80)),
    (10.0, (34, 211, 238, 0.72)),
    (16.0, (52, 211, 153, 0.68)),
    (22.0, (163, 230, 53, 0.68)),
    (27.0, (250, 204, 21, 0.72)),
    (32.0, (249, 115, 22, 0.78)),
    (37.0, (239, 68, 68, 0.85)),
    (45.0, (153, 27, 80, 0.92)),
]

HUMIDITY_STOPS = [
    (0.0, (255, 50, 0)),
    (20.0, (255, 200, 0)),
    (40.0, (255, 255, 200)),
    (60.0, (0, 255, 255)),
    (80.0, (0, 100, 255)),
    (100.0, (100, 0, 255)),
]


def http_get(url: str, headers: dict | None = None, timeout: int = 30) -> bytes:
    req = urllib.request.Request(url, headers=headers or {})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def find_latest_run(max_days_back: int = 2) -> tuple[datetime, str]:
    """Procura a rodada operacional mais recente (00Z ou 12Z) no dataserver do CPTEC."""
    now_utc = datetime.now(timezone.utc)
    candidates = []
    for day_offset in range(max_days_back + 1):
        d = now_utc - timedelta(days=day_offset)
        for run_hh in ("12", "00"):
            run_dt = datetime(d.year, d.month, d.day, int(run_hh), 0, 0, tzinfo=timezone.utc)
            if run_dt <= now_utc:
                candidates.append(run_dt)
    candidates.sort(reverse=True)

    for run_dt in candidates:
        run_tag = run_dt.strftime("%Y%m%d%H")
        run_url = f"{BASE_URL}/{run_dt:%Y/%m/%d/%H}"
        # Verifica se já há pelo menos f024 disponível
        probe_dt = run_dt + timedelta(hours=24)
        probe_inv = f"{run_url}/WRF_cpt_07KM_{run_tag}_{probe_dt:%Y%m%d%H}.inv"
        try:
            http_get(probe_inv, timeout=10)
            return run_dt, run_url
        except Exception:
            continue

    raise RuntimeError("Nenhuma rodada completa do WRF 07km encontrada no CPTEC.")


def parse_inv_ranges(inv_text: str) -> list[tuple[str, str, int, str]]:
    """Retorna lista de (var, level, start_byte, end_byte_str) para as variáveis alvo."""
    entries = []
    for line in inv_text.splitlines():
        parts = line.split(":")
        if len(parts) >= 5:
            entries.append((int(parts[1]), parts[3], parts[4]))

    ranges = []
    for i, (start, var, lvl) in enumerate(entries):
        if (var, lvl) in TARGET_VARS:
            end_str = str(entries[i + 1][0] - 1) if i + 1 < len(entries) else ""
            ranges.append((var, lvl, start, end_str))
    return ranges


def merge_ranges(ranges: list[tuple[str, str, int, str]], gap_threshold: int = 256_000):
    """Agrupa faixas de bytes próximas para reduzir o número de requisições HTTP."""
    sorted_r = sorted(ranges, key=lambda x: x[2])
    merged = []
    for _, _, start, end_str in sorted_r:
        end = int(end_str) if end_str else None
        if not merged:
            merged.append([start, end])
            continue
        prev_start, prev_end = merged[-1]
        if prev_end is not None and start - prev_end <= gap_threshold:
            merged[-1][1] = end
        else:
            merged.append([start, end])
    return merged


def fetch_hour_fields(run_url: str, run_tag: str, valid_dt: datetime) -> dict[str, np.ndarray]:
    """Baixa apenas os blocos GRIB2 necessários para um passo horário e decodifica com pygrib."""
    valid_tag = valid_dt.strftime("%Y%m%d%H")
    stem = f"WRF_cpt_07KM_{run_tag}_{valid_tag}"
    inv_text = http_get(f"{run_url}/{stem}.inv", timeout=20).decode("utf-8", errors="replace")
    ranges = parse_inv_ranges(inv_text)
    if not ranges:
        raise RuntimeError(f"Variáveis alvo não encontradas em {stem}.inv")

    merged = merge_ranges(ranges)
    grib_url = f"{run_url}/{stem}.grib2"
    buf = bytearray()
    for start, end in merged:
        end_str = "" if end is None else str(end)
        chunk = http_get(grib_url, headers={"Range": f"bytes={start}-{end_str}"}, timeout=45)
        buf.extend(chunk)

    out = {}
    with tempfile.NamedTemporaryFile(suffix=".grib2") as tmp:
        tmp.write(buf)
        tmp.flush()
        grbs = pygrib.open(tmp.name)
        for g in grbs:
            # Flip vertical para orientação Norte->Sul (topo->base da imagem)
            arr = np.flipud(np.asarray(g.values, dtype=np.float32))
            if g.shortName == "2t":
                out["temp"] = arr - 273.15
            elif g.shortName == "2r":
                out["humidity"] = np.clip(arr, 0.0, 100.0)
            elif g.shortName == "10u":
                out["u_kmh"] = arr * 3.6
            elif g.shortName == "10v":
                out["v_kmh"] = arr * 3.6
            elif g.shortName == "tp":
                out["apcp"] = np.maximum(arr, 0.0)
            elif g.shortName == "tcc":
                out["clouds"] = np.clip(arr, 0.0, 100.0)
            elif g.shortName == "vis":
                out["vis"] = np.maximum(arr, 0.0)
        grbs.close()

    return out


def interpolate_stops_rgba(values: np.ndarray, stops: list, global_alpha: float) -> np.ndarray:
    """Mapeia array 2D float32 para imagem RGBA uint8 usando stops lineares."""
    h, w = values.shape
    rgba = np.zeros((h, w, 4), dtype=np.uint8)

    t0, c0 = stops[0]
    mask_low = values <= t0
    rgba[mask_low, 0] = c0[0]
    rgba[mask_low, 1] = c0[1]
    rgba[mask_low, 2] = c0[2]
    a0 = c0[3] if len(c0) > 3 else 1.0
    rgba[mask_low, 3] = int(round(global_alpha * a0))

    for i in range(1, len(stops)):
        lo_t, lo_c = stops[i - 1]
        hi_t, hi_c = stops[i]
        mask = (values > lo_t) & (values <= hi_t)
        if not np.any(mask):
            continue
        s = (values[mask] - lo_t) / (hi_t - lo_t)
        lo_a = lo_c[3] if len(lo_c) > 3 else 1.0
        hi_a = hi_c[3] if len(hi_c) > 3 else 1.0
        rgba[mask, 0] = np.clip(np.round(lo_c[0] + s * (hi_c[0] - lo_c[0])), 0, 255).astype(np.uint8)
        rgba[mask, 1] = np.clip(np.round(lo_c[1] + s * (hi_c[1] - lo_c[1])), 0, 255).astype(np.uint8)
        rgba[mask, 2] = np.clip(np.round(lo_c[2] + s * (hi_c[2] - lo_c[2])), 0, 255).astype(np.uint8)
        rgba[mask, 3] = np.clip(np.round(global_alpha * (lo_a + s * (hi_a - lo_a))), 0, 255).astype(np.uint8)

    t_last, c_last = stops[-1]
    mask_high = values > t_last
    if np.any(mask_high):
        rgba[mask_high, 0] = c_last[0]
        rgba[mask_high, 1] = c_last[1]
        rgba[mask_high, 2] = c_last[2]
        a_last = c_last[3] if len(c_last) > 3 else 1.0
        rgba[mask_high, 3] = int(round(global_alpha * a_last))

    return rgba


def render_rain_rgba(rain_mm: np.ndarray) -> np.ndarray:
    """Renderiza chuva horária (mm/h) com transparência onde < 0.1 mm/h."""
    h, w = rain_mm.shape
    rgba = np.zeros((h, w, 4), dtype=np.uint8)
    mask = rain_mm >= 0.1
    if not np.any(mask):
        return rgba

    # Escala radar: 0.1 mm (ciano claro) -> 5 mm (azul) -> 15 mm (roxo) -> 30+ mm (magenta)
    stops = [
        (0.1, (56, 189, 248, 0.35)),
        (2.0, (37, 99, 235, 0.65)),
        (10.0, (124, 58, 237, 0.85)),
        (25.0, (219, 39, 119, 0.95)),
    ]
    sub = interpolate_stops_rgba(rain_mm, stops, 235)
    rgba[mask] = sub[mask]
    return rgba


def render_clouds_rgba(clouds_pct: np.ndarray) -> np.ndarray:
    """Renderiza cobertura de nuvens (%) com transparência onde < 15%."""
    h, w = clouds_pct.shape
    rgba = np.zeros((h, w, 4), dtype=np.uint8)
    mask = clouds_pct >= 15.0
    if not np.any(mask):
        return rgba
    t = np.clip((clouds_pct[mask] - 15.0) / 85.0, 0.0, 1.0)
    rgba[mask, 0] = np.round(180 + t * 70).astype(np.uint8)
    rgba[mask, 1] = np.round(190 + t * 62).astype(np.uint8)
    rgba[mask, 2] = np.round(205 + t * 50).astype(np.uint8)
    rgba[mask, 3] = np.round(35 + t * 145).astype(np.uint8)
    return rgba


def save_png(rgba: np.ndarray, path: Path) -> None:
    Image.fromarray(rgba, mode="RGBA").save(path, format="PNG", compress_level=4)


def pack_point_grid_gz(fields: dict[str, np.ndarray], rain_1h: np.ndarray, step: int, path: Path) -> tuple[int, int]:
    """
    Salva grid subamostrado (ou nativo se step=1) em binário Int16 (little-endian) + gzip.
    Ordem dos canais (6 x rows x cols int16):
      0: temp * 100 (°C)
      1: humidity * 10 (%)
      2: rain_1h * 100 (mm)
      3: clouds * 10 (%)
      4: u_kmh * 10 (km/h)
      5: v_kmh * 10 (km/h)
    """
    sl = (slice(None, None, step), slice(None, None, step))
    t = np.round(np.clip(fields["temp"][sl], -100, 100) * 100).astype("<i2")
    rh = np.round(np.clip(fields["humidity"][sl], 0, 100) * 10).astype("<i2")
    rn = np.round(np.clip(rain_1h[sl], 0, 300) * 100).astype("<i2")
    cl = np.round(np.clip(fields["clouds"][sl], 0, 100) * 10).astype("<i2")
    u = np.round(np.clip(fields["u_kmh"][sl], -300, 300) * 10).astype("<i2")
    v = np.round(np.clip(fields["v_kmh"][sl], -300, 300) * 10).astype("<i2")

    stacked = np.stack([t, rh, rn, cl, u, v], axis=0)
    with gzip.open(path, "wb", compresslevel=6) as f:
        f.write(stacked.tobytes())
    return t.shape


def main() -> int:
    parser = argparse.ArgumentParser(description="Ingestão do WRF 07km (CPTEC/INPE)")
    parser.add_argument("--out-dir", default="data/wrf", help="Diretório de saída")
    parser.add_argument("--hours", type=int, default=24, help="Número de horas a ingerir (máx 24 para slider diário)")
    parser.add_argument("--data-step", type=int, default=2, help="Fator de redução para lookup binário (1=7km, 2=14km)")
    parser.add_argument("--workers", type=int, default=4, help="Downloads paralelos")
    args = parser.parse_args()

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    run_dt, run_url = find_latest_run()
    run_tag = run_dt.strftime("%Y%m%d%H")
    print(f"[WRF] Rodada selecionada: {run_dt.isoformat()} ({run_url})")

    # Alinha as 24 horas ao dia local BRT de hoje, se a rodada permitir
    now_brt = datetime.now(BRT)
    today_00_brt_utc = datetime(now_brt.year, now_brt.month, now_brt.day, 0, 0, 0, tzinfo=BRT).astimezone(timezone.utc)
    if run_dt <= today_00_brt_utc and (today_00_brt_utc - run_dt) <= timedelta(hours=24):
        start_utc = today_00_brt_utc
    else:
        start_utc = run_dt + timedelta(hours=1)

    valid_dts = [start_utc + timedelta(hours=h) for h in range(args.hours)]
    prev_dt = start_utc - timedelta(hours=1)
    all_dts = ([prev_dt] if prev_dt >= run_dt else []) + valid_dts

    print(f"[WRF] Baixando {len(all_dts)} passos horários via HTTP Range ({args.workers} workers)...")
    results: dict[datetime, dict[str, np.ndarray]] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        futs = {pool.submit(fetch_hour_fields, run_url, run_tag, dt): dt for dt in all_dts}
        for fut in concurrent.futures.as_completed(futs):
            dt = futs[fut]
            results[dt] = fut.result()
            print(f"  ✓ {dt.astimezone(BRT):%Y-%m-%d %H:%M BRT}")

    # Gera overlays PNG e dados binários compactos
    rows, cols = results[valid_dts[0]]["temp"].shape
    d_rows, d_cols = None, None
    hour_entries = []

    for idx, dt in enumerate(valid_dts):
        fields = results[dt]
        prev_fields = results.get(dt - timedelta(hours=1))
        if prev_fields is not None and "apcp" in prev_fields:
            rain_1h = np.maximum(0.0, fields["apcp"] - prev_fields["apcp"])
        else:
            rain_1h = fields["apcp"]

        dt_brt = dt.astimezone(BRT)
        h_key = f"h{dt_brt.hour:02d}"

        save_png(interpolate_stops_rgba(fields["temp"], TEMP_STOPS, 240.0), out_dir / f"{h_key}_temperature.png")
        save_png(interpolate_stops_rgba(fields["humidity"], HUMIDITY_STOPS, 215.0), out_dir / f"{h_key}_humidity.png")
        save_png(render_rain_rgba(rain_1h), out_dir / f"{h_key}_rain.png")
        save_png(render_clouds_rgba(fields["clouds"]), out_dir / f"{h_key}_clouds.png")

        d_rows, d_cols = pack_point_grid_gz(fields, rain_1h, args.data_step, out_dir / f"{h_key}_data.bin.gz")

        hour_entries.append({
            "index": idx,
            "hour_brt": dt_brt.hour,
            "iso_utc": dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "iso_brt": dt_brt.strftime("%Y-%m-%dT%H:%M:%S-03:00"),
            "key": h_key,
        })

    # Coordenadas exatas do WRF_cpt_07KM conforme .ctl (ydef -57.901370 0.07, xdef 269.326050 0.07)
    dlat = 0.07
    dlon = 0.07
    south = -57.901370
    west = 269.326050 - 360.0  # -90.67395
    north = south + (rows - 1) * dlat
    east = west + (cols - 1) * dlon

    meta = {
        "source": "CPTEC/INPE WRF 07km",
        "model": "WRF_cpt_07KM",
        "resolution_km": 7,
        "run_utc": run_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "bounds": [[round(south, 6), round(west, 6)], [round(north, 6), round(east, 6)]],
        "overlay_grid": {"rows": rows, "cols": cols, "dlat": dlat, "dlon": dlon},
        "data_grid": {
            "rows": int(d_rows),
            "cols": int(d_cols),
            "step": args.data_step,
            "dlat": round(dlat * args.data_step, 6),
            "dlon": round(dlon * args.data_step, 6),
            "channels": ["temp_c_x100", "rh_pct_x10", "rain_mm_x100", "clouds_pct_x10", "u_kmh_x10", "v_kmh_x10"],
            "dtype": "int16",
        },
        "hours": hour_entries,
    }

    (out_dir / "meta.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False))
    total_mb = sum(p.stat().st_size for p in out_dir.iterdir() if p.is_file()) / (1024 * 1024)
    print(f"[WRF] Concluído! {len(hour_entries)} horas geradas em {out_dir} ({total_mb:.1f} MB total).")
    return 0


if __name__ == "__main__":
    sys.exit(main())

