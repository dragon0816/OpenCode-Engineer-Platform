@echo off
setlocal
chcp 65001 >nul
if not exist "%~dp0config\release.manifest.json" (
    echo Extract all files from the OEP ZIP before opening this installer.
    pause
    exit /b 1
)
echo Installing OEP. This may take a few minutes.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "%~dp0scripts\windows\Install-OEP.ps1" -Source "%~dp0." -DesktopShortcut %*
set "OEP_RESULT=%ERRORLEVEL%"
pause
exit /b %OEP_RESULT%
