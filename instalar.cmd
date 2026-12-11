@echo off
rem BrepoDeck: doble clic para instalar. Ejecuta install.ps1 sin cambiar la directiva de ejecución del sistema.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
if errorlevel 1 pause
