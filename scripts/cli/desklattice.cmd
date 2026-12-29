@echo off
setlocal
set "ELECTRON_RUN_AS_NODE=1"
set "DESKLATTICE_PACKAGED=1"
"%~dp0..\..\DeskLattice.exe" "%~dp0..\app.asar\packages\headless\dist\headless.js" %*
exit /b %ERRORLEVEL%
