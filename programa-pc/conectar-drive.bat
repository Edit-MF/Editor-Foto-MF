@echo off
chcp 65001 >nul
title Conectar o drive de entrega
cd /d "%~dp0"
if not exist node_modules call npm install --omit=dev
if not exist google-cliente.json (
  echo.
  echo Falta o arquivo google-cliente.json nesta pasta. Veja o LEIA-ME.txt.
  echo.
  pause
  exit /b 1
)
node drive.js conectar
pause
