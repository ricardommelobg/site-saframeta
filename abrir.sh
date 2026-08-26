#!/bin/bash
# ─────────────────────────────────────────────
#  abrir.sh — Inicia servidor e abre o site
# ─────────────────────────────────────────────

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT=8181
PID_FILE="/tmp/saframeta-server.pid"
LOG_FILE="/tmp/saframeta-server.log"

# Para servidor existente se houver
if [ -f "$PID_FILE" ]; then
  OLD_PID=$(cat "$PID_FILE")
  kill "$OLD_PID" 2>/dev/null
  sleep 1
fi

# Garante que a porta está livre
fuser -k ${PORT}/tcp 2>/dev/null
sleep 1

# Inicia servidor
cd "$DIR"
nohup python3 -m http.server $PORT > "$LOG_FILE" 2>&1 &
echo $! > "$PID_FILE"

# Aguarda servidor subir
for i in {1..10}; do
  STATUS=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:$PORT/ 2>/dev/null)
  if [ "$STATUS" = "200" ]; then
    echo "✅  Servidor rodando em http://localhost:$PORT"
    break
  fi
  sleep 1
done

# Abre no navegador
xdg-open "http://localhost:$PORT/" 2>/dev/null || \
  sensible-browser "http://localhost:$PORT/" 2>/dev/null || \
  echo "Acesse manualmente: http://localhost:$PORT"
