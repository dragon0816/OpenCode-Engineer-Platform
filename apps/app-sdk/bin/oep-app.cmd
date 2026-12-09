@echo off
setlocal
rem oep-app: the OEP Application SDK. It runs on the Node runtime that OEP already ships, so no separate Node.js is needed:
rem OEP.exe in the desktop app, vendor\node\node.exe in the bundled ZIP, and node on PATH in a source checkout.
rem Installed: <release>\sdk\bin\oep-app.cmd next to <release>\sdk\oep-app.mjs. Checkout: apps\app-sdk\bin with apps\app-sdk\src\cli.ts.
set "OEP_APP_CLI=%~dp0..\oep-app.mjs"
for %%I in ("%~dp0..\..") do set "OEP_APP_RELEASE=%%~fI"
if not exist "%OEP_APP_CLI%" set "OEP_APP_CLI=%~dp0..\src\cli.ts"
if not exist "%~dp0..\oep-app.mjs" for %%I in ("%~dp0..\..\..") do set "OEP_APP_RELEASE=%%~fI"
set "OEP_APP_NODE=node"
if exist "%OEP_APP_RELEASE%\vendor\node\node.exe" set "OEP_APP_NODE=%OEP_APP_RELEASE%\vendor\node\node.exe"
if exist "%OEP_APP_RELEASE%\OEP.exe" set "OEP_APP_NODE=%OEP_APP_RELEASE%\OEP.exe"
if exist "%OEP_APP_RELEASE%\OEP.exe" set "ELECTRON_RUN_AS_NODE=1"
"%OEP_APP_NODE%" --disable-warning=ExperimentalWarning "%OEP_APP_CLI%" %*
exit /b %ERRORLEVEL%
