@echo off
title Robo de Figurinhas
cd /d "%~dp0"
echo Atualizando o robo...
powershell -NoProfile -Command "try { iwr (\"https://raw.githubusercontent.com/juniorloiola777/figurinhas-site/main/robo/index.js?v=\" + (Get-Random)) -OutFile index.js -UseBasicParsing -Headers @{\"Cache-Control\"=\"no-cache\"} } catch { Write-Host \"Sem internet pra atualizar, usando a versao atual.\" }"
if not exist node_modules call npm install
node index.js
pause
