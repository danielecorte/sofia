@echo off
rem Installazione dai sorgenti su Windows: apre l'installer grafico. Richiede Python 3.10+ (con tcl/tk, incluso di serie).
cd /d "%~dp0"
set "PYW="
where pyw >nul 2>nul && set "PYW=pyw -3"
if not defined PYW where pythonw >nul 2>nul && set "PYW=pythonw"
if not defined PYW (
  echo Python non e' installato. Scaricalo da python.org e, durante l'installazione,
  echo spunta "Add python.exe to PATH". Poi fai di nuovo doppio clic su installa.bat.
  start "" https://www.python.org/downloads/windows/
  pause
  exit /b 1
)
start "" %PYW% installer\installa_gui.py %*
