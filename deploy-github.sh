#!/bin/bash

# Configura o email do git 
git config user.email "ricardommelobg@gmail.com"

echo "Iniciando deploy (push) para o GitHub..."

# Adiciona todos os arquivos modificados
git add .

# Cria o commit com a data e hora atual
git commit -m "Deploy: $(date +'%Y-%m-%d %H:%M:%S')"

# Faz o push para a branch main (se a sua branch principal for master, mude 'main' para 'master' abaixo)
git push origin main

echo "Push para o GitHub finalizado!"
