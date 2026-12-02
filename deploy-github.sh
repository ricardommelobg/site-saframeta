#!/bin/bash
set -euo pipefail

if ! repo_root=$(git rev-parse --show-toplevel 2>/dev/null); then
    echo "Erro: execute este script dentro de um repositório Git." >&2
    exit 1
fi

cd "$repo_root"

branch=$(git branch --show-current)
if [[ "$branch" != "main" ]]; then
    echo "Erro: o deploy deve ser executado no branch main (branch atual: ${branch:-desanexado})." >&2
    exit 1
fi

echo "Iniciando deploy (push) para o GitHub..."

git add -A

if git diff --cached --quiet; then
    echo "Nenhuma alteração nova para commitar."
else
    git commit -m "Deploy: $(date +'%Y-%m-%d %H:%M:%S')"
fi

git push origin HEAD:main

echo "Push para o GitHub finalizado com sucesso."
