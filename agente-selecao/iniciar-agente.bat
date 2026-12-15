@echo off
chcp 65001 >nul
title Monte Filmes - Selecao de fotos
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Falta instalar o Node.js. Baixe a versao LTS em https://nodejs.org e abra este arquivo de novo.
  echo.
  pause
  exit /b 1
)
if not exist node_modules (
  echo Primeira vez: preparando o programa, aguarde...
  call npm install --omit=dev
)
if not exist config.txt (
  copy config.txt.exemplo config.txt >nul
  echo.
  echo Abra o arquivo config.txt, preencha PORTAL= e CHAVE= e salve.
  notepad config.txt
)
node agente.js
pause
