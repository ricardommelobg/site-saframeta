#!/bin/bash

# Cores para o terminal
GREEN='\033[0;32m'
BLUE='\033[0;34m'
RED='\033[0;31m'
NC='\033[0m' # No Color

echo -e "${BLUE}🚀 Iniciando processo de publicação do site...${NC}"

echo -e "${BLUE}☁️  Enviando arquivos para o Vercel (Produção)...${NC}"

# O parâmetro --prod garante que vai para produção
# O parâmetro --yes pula as perguntas de confirmação
if npx vercel --prod --yes; then
    echo -e "${GREEN}===========================================${NC}"
    echo -e "${GREEN}🎉 SITE PUBLICADO COM SUCESSO NO VERCEL! 🎉${NC}"
    echo -e "${GREEN}===========================================${NC}"
else
    echo -e "${RED}❌ Ocorreu um erro durante a publicação no Vercel.${NC}"
    exit 1
fi
