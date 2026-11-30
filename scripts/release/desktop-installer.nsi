; OEP desktop installer. It carries the verified desktop release tree, extracts it to a
; temporary folder and hands over to scripts\windows\Install-OEPDesktop.ps1, which runs the
; existing Install-OEP.ps1 or Upgrade-OEP.ps1. Versions, data and rollback stay with those
; scripts, so there is no second installation lifecycle here.
;
; Defines passed by scripts/release/build-desktop.mjs: VERSION, PAYLOAD, OUTFILE, ICON.
; "setup.exe /EXTRACT=<folder>" only extracts the release tree, for build verification.

Unicode true
ManifestDPIAware true
SetCompressor /SOLID lzma
SetCompressorDictSize 64
SetDatablockOptimize on
SetDateSave off
RequestExecutionLevel user
CRCCheck on
XPStyle on

!include MUI2.nsh
!include FileFunc.nsh
!include LogicLib.nsh
!include WinMessages.nsh

; NSIS 3.11's InstFiles progress control uses positions 0 through 30000.
!define InstallProgressControl 1004
!define NsisProgressMaximum 30000
!define SetupProgressMaximum 120000

Name "OEP ${VERSION}"
OutFile "${OUTFILE}"
BrandingText "OEP ${VERSION}"
InstallDir "$LOCALAPPDATA\Programs\OEP"
ShowInstDetails show

VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=0 "ProductName" "OEP"
VIAddVersionKey /LANG=0 "FileDescription" "OEP desktop installer"
VIAddVersionKey /LANG=0 "CompanyName" "OpenCode-Engineer-Platform"
VIAddVersionKey /LANG=0 "LegalCopyright" "MIT License"
VIAddVersionKey /LANG=0 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=0 "ProductVersion" "${VERSION}"

!define MUI_ICON "${ICON}"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TEXT "$(WelcomeText)"
!define MUI_COMPONENTSPAGE_NODESC
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "$(RunText)"
!define MUI_FINISHPAGE_RUN_FUNCTION LaunchOEP
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE "TradChinese"
!insertmacro MUI_LANGUAGE "English"

LangString WelcomeText ${LANG_TRADCHINESE} "這會在你的帳號安裝或升級 OEP ${VERSION} 桌面版，不需要系統管理員權限。$\r$\n$\r$\n既有的 OEP 資料與設定（%LOCALAPPDATA%\OEP）會保留。升級前會自動備份，失敗時會自動回退。$\r$\n$\r$\n若 OEP 正在執行，安裝程式會先停止它。"
LangString WelcomeText ${LANG_ENGLISH} "This installs or upgrades the OEP ${VERSION} desktop app for your account. No administrator rights are needed.$\r$\n$\r$\nExisting OEP data and settings (%LOCALAPPDATA%\OEP) are kept. Upgrades back up first and roll back automatically on failure.$\r$\n$\r$\nIf OEP is running, setup stops it first."
LangString RunText ${LANG_TRADCHINESE} "開啟 OEP"
LangString RunText ${LANG_ENGLISH} "Open OEP"
LangString AppSection ${LANG_TRADCHINESE} "OEP 桌面版"
LangString AppSection ${LANG_ENGLISH} "OEP desktop app"
LangString DesktopSection ${LANG_TRADCHINESE} "建立桌面捷徑（首次安裝）"
LangString DesktopSection ${LANG_ENGLISH} "Desktop shortcut (first installation)"
LangString Extracting ${LANG_TRADCHINESE} "正在準備安裝檔案…"
LangString Extracting ${LANG_ENGLISH} "Preparing the installation files…"
LangString Installing ${LANG_TRADCHINESE} "正在驗證並安裝 OEP，可能需要幾分鐘…"
LangString Installing ${LANG_ENGLISH} "Verifying and installing OEP. This can take a few minutes…"
LangString Failed ${LANG_TRADCHINESE} "OEP 安裝或升級沒有完成，原有的 OEP 與資料不受影響。原因已寫入紀錄檔：$\r$\n$LogPath$\r$\n$\r$\n要現在開啟紀錄檔嗎？"
LangString Failed ${LANG_ENGLISH} "OEP was not installed or upgraded. The existing OEP and its data are unchanged. The reason is in the log:$\r$\n$LogPath$\r$\n$\r$\nOpen the log now?"
LangString FailedShort ${LANG_TRADCHINESE} "安裝沒有完成。"
LangString FailedShort ${LANG_ENGLISH} "Setup did not complete."

Var LogPath
Var ExtractTo
Var ProgressWindow

Function .onInit
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/EXTRACT=" $ExtractTo
  ${If} ${Errors}
    StrCpy $ExtractTo ""
  ${Else}
    SetSilent silent
  ${EndIf}
FunctionEnd

Section "$(AppSection)" SecApp
  SectionIn RO
SectionEnd

Section "$(DesktopSection)" SecDesktop
SectionEnd

Section "-Install"
  InitPluginsDir
  StrCpy $LogPath "$TEMP\OEP-setup-${VERSION}.log"
  ${If} $ExtractTo != ""
    SetOutPath "$ExtractTo"
  ${Else}
    StrCpy $ProgressWindow 0
    ${IfNot} ${Silent}
      FindWindow $2 "#32770" "" $HWNDPARENT
      GetDlgItem $ProgressWindow $2 ${InstallProgressControl}
      ; Allocate the first quarter of the bar to NSIS extraction.
      SendMessage $ProgressWindow ${PBM_SETRANGE32} 0 ${SetupProgressMaximum}
    ${EndIf}
    Delete "$LogPath"
    DetailPrint "$(Extracting)"
    SetDetailsPrint none
    SetOutPath "$PLUGINSDIR\release"
  ${EndIf}
  ; The only copy of the release tree in this installer.
  File /r "${PAYLOAD}\*"
  SetDetailsPrint both
  ${If} $ExtractTo != ""
    SetErrorLevel 0
    Quit
  ${EndIf}
  SetOutPath "$PLUGINSDIR"
  StrCpy $1 ""
  ${If} ${SectionIsSelected} ${SecDesktop}
    StrCpy $1 "-DesktopShortcut"
  ${EndIf}
  ; Silent installs take the built-in gateway's LAN choice from oep-gateway.json instead of asking.
  ${If} ${Silent}
    StrCpy $1 "$1 -Silent"
  ${EndIf}
  DetailPrint "$(Installing)"
  ; The installer is a 32-bit program. Sysnative starts the 64-bit Windows PowerShell.
  nsExec::ExecToLog '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\release\scripts\windows\Install-OEPDesktop.ps1" -Source "$PLUGINSDIR\release" -Log "$LogPath" -SetupDirectory "$EXEDIR\." -InstallerLanguage $LANGUAGE -ProgressWindow $ProgressWindow $1'
  Pop $0
  ${If} $0 == 0
  ${AndIf} $ProgressWindow != 0
    SendMessage $ProgressWindow ${PBM_SETRANGE32} 0 ${NsisProgressMaximum}
  ${EndIf}
  RMDir /r "$PLUGINSDIR\release"
  ${If} $0 != 0
    MessageBox MB_YESNO|MB_ICONSTOP "$(Failed)" /SD IDNO IDNO skip
    ExecShell "open" "$LogPath"
    skip:
    SetErrorLevel 1
    Abort "$(FailedShort)"
  ${EndIf}
SectionEnd

Function LaunchOEP
  Exec '"$LOCALAPPDATA\Programs\OEP\${VERSION}\OEP.exe"'
FunctionEnd
