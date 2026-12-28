@echo off
setlocal
title Personal Budget
echo 1. Abrir Personal Budget
echo 2. Diagnostico
echo 3. Primera instalacion
choice /c 123 /n /m "Elige una opcion: "
if errorlevel 4 exit /b 1
if errorlevel 3 (set "mode=instalar") else if errorlevel 2 (set "mode=diagnostico") else (set "mode=abrir")
wsl.exe --cd "%~dp0." -- bash scripts/personal-budget.sh %mode%
if errorlevel 1 echo Revisa los avisos anteriores y docs/installation.md.
pause
