; OEP desktop installer. It carries the desktop release ZIP and its published SHA-256.
; Install-OEPDesktop.ps1 verifies and extracts the ZIP before running the
; existing Install-OEP.ps1 or Upgrade-OEP.ps1. Versions, data and rollback stay with those
; scripts, so there is no second installation lifecycle here.
;
; Build defines include VERSION, PAYLOAD, PAYLOAD_SHA256, MANIFEST_SHA256 and WINDOWS_SCRIPTS.
; "setup.exe /EXTRACT=<folder>" only extracts the release tree, for build verification.

Unicode true
ManifestDPIAware true
SetCompressor lzma
SetCompressorDictSize 64
SetDatablockOptimize on
SetDateSave off
RequestExecutionLevel user
CRCCheck force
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
!define MUI_PAGE_CUSTOMFUNCTION_SHOW ShowSetupResult
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE "TradChinese"
!insertmacro MUI_LANGUAGE "English"

LangString WelcomeText ${LANG_TRADCHINESE} "這會在你的帳號安裝或升級 OEP ${VERSION} 桌面版，不需要系統管理員權限。$\r$\n$\r$\n既有的 OEP 資料與設定（%LOCALAPPDATA%\OEP）會保留。升級前會自動備份，失敗時會自動回退。$\r$\n$\r$\n若升級或修復時 OEP 正在執行，安裝程式會在完成後重新開啟 OEP。"
LangString WelcomeText ${LANG_ENGLISH} "This installs or upgrades the OEP ${VERSION} desktop app for your account. No administrator rights are needed.$\r$\n$\r$\nExisting OEP data and settings (%LOCALAPPDATA%\OEP) are kept. Upgrades back up first and roll back automatically on failure.$\r$\n$\r$\nIf OEP is running during an upgrade or repair, setup reopens it when finished."
LangString RunText ${LANG_TRADCHINESE} "開啟 OEP"
LangString RunText ${LANG_ENGLISH} "Open OEP"
LangString LanDeclinedText ${LANG_TRADCHINESE} "OEP 已安裝。未取得 Windows 系統管理員核准，LLM Gateway 已設為僅供這台電腦使用。"
LangString LanDeclinedText ${LANG_ENGLISH} "OEP is installed. Windows administrator approval was declined, so the LLM gateway was set up for this computer only."
LangString FirewallRemovalText ${LANG_TRADCHINESE} "Gateway 已設為僅供這台電腦使用。Windows 防火牆規則仍然開啟，可在 OEP 的模型提供者設定中重試移除。"
LangString FirewallRemovalText ${LANG_ENGLISH} "The gateway listens on this computer only. Its Windows Firewall rule is still open. You can retry removal in OEP Model Providers."
LangString GatewayPortText ${LANG_TRADCHINESE} "內建 LLM Gateway 連接埠 $GatewayPort"
LangString GatewayPortText ${LANG_ENGLISH} "Built-in LLM gateway port $GatewayPort"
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
LangString GatewayLocalChoice ${LANG_TRADCHINESE} "選擇 LLM Gateway。$\r$\n$\r$\n是：安裝內建 Gateway，僅供這台電腦使用。$\r$\n否：查看區域網路及現有 Gateway 選項。$\r$\n取消：結束安裝。"
LangString GatewayLocalChoice ${LANG_ENGLISH} "Choose an LLM gateway.$\r$\n$\r$\nYes: Install the built-in gateway for this computer only.$\r$\nNo: See LAN and existing gateway options.$\r$\nCancel: Exit setup."
LangString GatewayNetworkChoice ${LANG_TRADCHINESE} "是：安裝內建 Gateway 並分享給同一子網路，需要 Windows 系統管理員核准。$\r$\n否：使用這台或另一台電腦上的現有 Gateway。$\r$\n取消：結束安裝。"
LangString GatewayNetworkChoice ${LANG_ENGLISH} "Yes: Install the built-in gateway and share it on the local subnet with Windows administrator approval.$\r$\nNo: Use a gateway already on this computer or another computer.$\r$\nCancel: Exit setup."

Var LogPath
Var ExtractTo
Var ProgressWindow
Var Repair
Var SkipLaunch
Var LanDeclined
Var GatewayPort
Var GatewayMode

Function .onInit
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/EXTRACT=" $ExtractTo
  ${If} ${Errors}
    StrCpy $ExtractTo ""
  ${Else}
    SetSilent silent
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "/REPAIR" $R1
  ${IfNot} ${Errors}
  ${AndIf} $R1 == ""
    StrCpy $Repair "-Repair"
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
  SetOutPath "$PLUGINSDIR"
  SetDetailsPrint none
  File "${WINDOWS_SCRIPTS}\Install-OEPDesktop.ps1"
  File "${WINDOWS_SCRIPTS}\OEP-Maintenance.ps1"
  SetDetailsPrint both
  Delete "$LogPath"
  ${If} $ExtractTo == ""
    StrCpy $ProgressWindow 0
    ${IfNot} ${Silent}
      FindWindow $2 "#32770" "" $HWNDPARENT
      GetDlgItem $ProgressWindow $2 ${InstallProgressControl}
      ; Allocate the first quarter of the bar to NSIS extraction.
      SendMessage $ProgressWindow ${PBM_SETRANGE32} 0 ${SetupProgressMaximum}
    ${EndIf}
    ${If} $Repair == ""
      ; A matching version needs neither extraction nor PowerShell 7.
      nsExec::ExecToLog '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\Install-OEPDesktop.ps1" -CheckOnly -Log "$LogPath" -InstallRoot "$INSTDIR\." -ReleaseVersion "${VERSION}" -ManifestSha256 "${MANIFEST_SHA256}" -InstallerLanguage $LANGUAGE -ProgressWindow $ProgressWindow'
      Pop $0
      ${If} $0 == 0
        StrCpy $SkipLaunch 1
        Goto done
      ${EndIf}
    ${EndIf}
  ${EndIf}
  DetailPrint "$(Extracting)"
  SetDetailsPrint none
  ; The published ZIP stores files without compression. Keep the payload LZMA-compressed in setup.
  File /oname=release.zip "${PAYLOAD}"
  SetDetailsPrint both
  ${If} $ExtractTo != ""
    nsExec::ExecToLog '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\Install-OEPDesktop.ps1" -Source "$PLUGINSDIR\release.zip" -PackageSha256 "${PAYLOAD_SHA256}" -ManifestSha256 "${MANIFEST_SHA256}" -ReleaseVersion "${VERSION}" -Log "$LogPath" -ExtractTo "$ExtractTo"'
    Pop $0
    ${If} $0 != 0
      SetErrorLevel 1
    ${Else}
      SetErrorLevel 0
    ${EndIf}
    Quit
  ${EndIf}
  SetOutPath "$PLUGINSDIR"
  StrCpy $1 ""
  ${If} ${SectionIsSelected} ${SecDesktop}
    StrCpy $1 "-DesktopShortcut"
  ${EndIf}
  ; Silent installs keep the current gateway or take the mode from oep-gateway.json.
  ${If} ${Silent}
    StrCpy $1 "$1 -Silent"
  ${EndIf}
  DetailPrint "$(Installing)"
  ; The installer is a 32-bit program. Sysnative starts the 64-bit Windows PowerShell.
  run_setup:
  nsExec::ExecToLog '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -File "$PLUGINSDIR\Install-OEPDesktop.ps1" -Source "$PLUGINSDIR\release.zip" -PackageSha256 "${PAYLOAD_SHA256}" -ReleaseVersion "${VERSION}" -ManifestSha256 "${MANIFEST_SHA256}" -Log "$LogPath" -SetupDirectory "$EXEDIR\." -InstallRoot "$INSTDIR\." -InstallerLanguage $LANGUAGE -ProgressWindow $ProgressWindow -GatewayPortFile "$PLUGINSDIR\gateway-port.txt" -GatewayFirewallPendingFile "$PLUGINSDIR\gateway-firewall-pending.txt" $1 $Repair $GatewayMode'
  Pop $0
  ${If} $0 == 15
  ${AndIfNot} ${Silent}
  ${AndIf} $GatewayMode == ""
    MessageBox MB_YESNOCANCEL|MB_ICONQUESTION "$(GatewayLocalChoice)" IDYES choose_local IDNO choose_network
    Goto cancel_setup
    choose_network:
    MessageBox MB_YESNOCANCEL|MB_ICONQUESTION "$(GatewayNetworkChoice)" IDYES choose_lan IDNO choose_remote
    Goto cancel_setup
    choose_local:
    StrCpy $GatewayMode "-GatewayMode local"
    Goto run_setup
    choose_lan:
    StrCpy $GatewayMode "-GatewayMode lan"
    Goto run_setup
    choose_remote:
    StrCpy $GatewayMode "-GatewayMode remote"
    Goto run_setup
  ${EndIf}
  ${If} ${FileExists} "$PLUGINSDIR\gateway-port.txt"
    FileOpen $1 "$PLUGINSDIR\gateway-port.txt" r
    FileRead $1 $GatewayPort
    FileClose $1
  ${EndIf}
  ${If} $0 == 12
    cancel_setup:
    SetErrorLevel 0
    Quit
  ${EndIf}
  ${If} $0 == 11
  ${OrIf} $0 == 14
    StrCpy $SkipLaunch 1
  ${EndIf}
  ${If} $0 == 13
  ${OrIf} $0 == 14
    StrCpy $LanDeclined 1
  ${EndIf}
  ${If} $0 == 11
  ${OrIf} $LanDeclined == 1
    StrCpy $0 0
  ${EndIf}
  done:
  ${If} $0 == 0
  ${AndIf} $ProgressWindow != 0
    SendMessage $ProgressWindow ${PBM_SETRANGE32} 0 ${NsisProgressMaximum}
  ${EndIf}
  ${If} $0 != 0
    MessageBox MB_YESNO|MB_ICONSTOP "$(Failed)" /SD IDNO IDNO skip
    ExecShell "open" "$LogPath"
    skip:
    SetErrorLevel 1
    Abort "$(FailedShort)"
  ${EndIf}
SectionEnd

Function ShowSetupResult
  ${If} $LanDeclined == 1
    StrCpy $0 "$(LanDeclinedText)"
  ${Else}
    ${NSD_GetText} $mui.FinishPage.Text $0
  ${EndIf}
  ${If} $GatewayPort != ""
    StrCpy $0 "$0$\r$\n$\r$\n$(GatewayPortText)"
  ${EndIf}
  ${If} ${FileExists} "$PLUGINSDIR\gateway-firewall-pending.txt"
    StrCpy $0 "$0$\r$\n$\r$\n$(FirewallRemovalText)"
  ${EndIf}
  ${NSD_SetText} $mui.FinishPage.Text $0
FunctionEnd

Function LaunchOEP
  ${If} $SkipLaunch != 1
    nsExec::ExecToLog '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\Install-OEPDesktop.ps1" -LaunchInstalled -Log "$LogPath" -InstallRoot "$INSTDIR\."'
    Pop $0
  ${EndIf}
FunctionEnd
