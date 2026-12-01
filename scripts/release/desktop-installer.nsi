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
!include TextFunc.nsh
!include WinMessages.nsh
!include nsDialogs.nsh

; NSIS 3.11's InstFiles progress control uses positions 0 through 30000.
!define InstallProgressControl 1004
!define NsisProgressMaximum 30000
!define SetupProgressMaximum 120000
!define SetupPowerShell '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\Install-OEPDesktop.ps1"'
!define SetupRelease '-Source "$PLUGINSDIR\release.zip" -PackageSha256 "${PAYLOAD_SHA256}" -ReleaseVersion "${VERSION}" -ManifestSha256 "${MANIFEST_SHA256}" -Log "$LogPath"'
!define SetupTarget '-SetupDirectory "$EXEDIR\." -InstallRoot "$INSTDIR\." -InstallerLanguage $LANGUAGE'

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
Page custom ShowGatewayPage SaveGatewayChoice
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
LangString Failed ${LANG_TRADCHINESE} "OEP 安裝或升級沒有完成，詳細資訊請見紀錄檔。$\r$\n$LogPath$\r$\n$\r$\n要現在開啟紀錄檔嗎？"
LangString Failed ${LANG_ENGLISH} "OEP setup did not complete. See the setup log for details.$\r$\n$LogPath$\r$\n$\r$\nOpen the log now?"
LangString GatewayTitle ${LANG_TRADCHINESE} "選擇 LLM Gateway"
LangString GatewayTitle ${LANG_ENGLISH} "Choose an LLM gateway"
LangString GatewaySubtitle ${LANG_TRADCHINESE} "選擇 OEP 使用的 Gateway。"
LangString GatewaySubtitle ${LANG_ENGLISH} "Choose the gateway OEP will use."
LangString GatewayLocal ${LANG_TRADCHINESE} "安裝內建 Gateway，僅供這台電腦使用"
LangString GatewayLocal ${LANG_ENGLISH} "Install the built-in gateway for this computer only"
LangString GatewayLocalDetail ${LANG_TRADCHINESE} "無須系統管理員權限，也不會變更防火牆。"
LangString GatewayLocalDetail ${LANG_ENGLISH} "No firewall changes or administrator approval needed."
LangString GatewayLocalFirewall ${LANG_TRADCHINESE} "Windows 可能會要求系統管理員核准，以移除防火牆規則。"
LangString GatewayLocalFirewall ${LANG_ENGLISH} "Windows may ask for administrator approval to remove the firewall rule."
LangString GatewayLan ${LANG_TRADCHINESE} "安裝內建 Gateway，並透過區域網路分享"
LangString GatewayLan ${LANG_ENGLISH} "Install the built-in gateway and share it on the local network"
LangString GatewayLanDetail ${LANG_TRADCHINESE} "Windows 會要求系統管理員核准，開放同一子網路的存取。其他電腦需要 Gateway 金鑰。若未核准，Gateway 僅供本機使用。"
LangString GatewayLanDetail ${LANG_ENGLISH} "Windows asks for administrator approval to allow access on the same subnet. Other computers need the gateway key. If declined, the gateway stays local."
LangString GatewayRemote ${LANG_TRADCHINESE} "使用這台電腦或其他電腦上的現有 Gateway"
LangString GatewayRemote ${LANG_ENGLISH} "Use an existing gateway on this or another computer"
LangString GatewayRemoteNew ${LANG_TRADCHINESE} "首次開啟 OEP 時，可在 Gateway 設定中輸入網址和選填的金鑰。"
LangString GatewayRemoteNew ${LANG_ENGLISH} "On first start, enter the address and optional key in Gateway settings."
LangString GatewayRemoteExisting ${LANG_TRADCHINESE} "OEP 會自動連線到這台電腦上偵測到的 Gateway。"
LangString GatewayRemoteExisting ${LANG_ENGLISH} "OEP will connect to the gateway it found on this computer."
LangString GatewayRemoteKeep ${LANG_TRADCHINESE} "OEP 會保留目前的遠端 Gateway 連線。"
LangString GatewayRemoteKeep ${LANG_ENGLISH} "OEP will keep your current remote gateway connection."

Var LogPath
Var ExtractTo
Var ProgressWindow
Var Repair
Var SkipLaunch
Var LanDeclined
Var GatewayPort
Var GatewayMode
Var GatewayLocalRadio
Var GatewayLanRadio
Var GatewayRemoteRadio
Var GatewayLocalInfo
Var GatewayRemoteInfo
Var GatewayPrepared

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

Function PrepareSetup
  InitPluginsDir
  StrCpy $LogPath "$TEMP\OEP-setup-${VERSION}.log"
  Delete "$LogPath"
  SetOutPath "$PLUGINSDIR"
  SetDetailsPrint none
  File "${WINDOWS_SCRIPTS}\Install-OEPDesktop.ps1"
  File "${WINDOWS_SCRIPTS}\OEP-Maintenance.ps1"
  SetDetailsPrint both
FunctionEnd

Function ExtractSetupArchive
  DetailPrint "$(Extracting)"
  SetOutPath "$PLUGINSDIR"
  SetDetailsPrint none
  ; The published ZIP stores files without compression. Keep the payload LZMA-compressed in setup.
  File /oname=release.zip "${PAYLOAD}"
  SetDetailsPrint both
FunctionEnd

Function CheckInstalled
  StrCpy $0 10
  ${If} $Repair == ""
    ; A matching version needs neither extraction nor PowerShell 7.
    nsExec::ExecToLog '${SetupPowerShell} -CheckOnly -Log "$LogPath" -InstallRoot "$INSTDIR\." -ReleaseVersion "${VERSION}" -ManifestSha256 "${MANIFEST_SHA256}" -InstallerLanguage $LANGUAGE -ProgressWindow $ProgressWindow'
    Pop $0
  ${EndIf}
FunctionEnd

Function ShowGatewayPage
  ; The wizard owns the controls. Hidden PowerShell only inspects the verified release.
  ${If} $GatewayPrepared != 1
    StrCpy $ProgressWindow 0
    Call PrepareSetup
    Call CheckInstalled
    ${If} $0 == 0
      StrCpy $SkipLaunch 1
      Abort
    ${EndIf}
    !insertmacro MUI_HEADER_TEXT "$(GatewayTitle)" "$(Extracting)"
    Call ExtractSetupArchive
    nsExec::ExecToLog '${SetupPowerShell} ${SetupRelease} ${SetupTarget} -PrepareGatewayPage'
    Pop $0
    ${If} $0 != 0
      Call FailSetup
    ${EndIf}
    ${IfNot} ${FileExists} "$PLUGINSDIR\gateway-choice.txt"
      ; Another setup may have finished installing this version during preflight.
      StrCpy $SkipLaunch 1
      Abort
    ${EndIf}
    FileOpen $0 "$PLUGINSDIR\gateway-choice.txt" r
    FileRead $0 $GatewayMode
    FileRead $0 $GatewayLocalInfo
    FileRead $0 $GatewayRemoteInfo
    FileClose $0
    ${TrimNewLines} $GatewayMode $GatewayMode
    ${TrimNewLines} $GatewayLocalInfo $GatewayLocalInfo
    ${TrimNewLines} $GatewayRemoteInfo $GatewayRemoteInfo
    StrCpy $GatewayPrepared 1
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "$(GatewayTitle)" "$(GatewaySubtitle)"
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Call FailSetup
  ${EndIf}
  ${NSD_CreateRadioButton} 0 0 100% 12u "$(GatewayLocal)"
  Pop $GatewayLocalRadio
  ${If} $GatewayLocalInfo == "firewall"
    StrCpy $0 "$(GatewayLocalFirewall)"
  ${Else}
    StrCpy $0 "$(GatewayLocalDetail)"
  ${EndIf}
  ${NSD_CreateLabel} 12u 14u 92% 23u "$0"
  Pop $0
  ${NSD_CreateRadioButton} 0 38u 100% 12u "$(GatewayLan)"
  Pop $GatewayLanRadio
  ${NSD_CreateLabel} 12u 52u 92% 32u "$(GatewayLanDetail)"
  Pop $0
  ${NSD_CreateRadioButton} 0 85u 100% 12u "$(GatewayRemote)"
  Pop $GatewayRemoteRadio
  ${If} $GatewayRemoteInfo == "existing"
    StrCpy $0 "$(GatewayRemoteExisting)"
  ${ElseIf} $GatewayRemoteInfo == "remote"
    StrCpy $0 "$(GatewayRemoteKeep)"
  ${Else}
    StrCpy $0 "$(GatewayRemoteNew)"
  ${EndIf}
  ${NSD_CreateLabel} 12u 99u 92% 28u "$0"
  Pop $0
  ${If} $GatewayMode == "lan"
    ${NSD_Check} $GatewayLanRadio
  ${ElseIf} $GatewayMode == "remote"
    ${NSD_Check} $GatewayRemoteRadio
  ${Else}
    ${NSD_Check} $GatewayLocalRadio
  ${EndIf}
  GetFunctionAddress $0 SaveGatewayChoice
  nsDialogs::OnBack $0
  nsDialogs::Show
FunctionEnd

Function SaveGatewayChoice
  ${NSD_GetState} $GatewayLanRadio $0
  ${NSD_GetState} $GatewayRemoteRadio $1
  ${If} $0 == ${BST_CHECKED}
    StrCpy $GatewayMode "lan"
  ${ElseIf} $1 == ${BST_CHECKED}
    StrCpy $GatewayMode "remote"
  ${Else}
    StrCpy $GatewayMode "local"
  ${EndIf}
FunctionEnd

Function FailSetup
  MessageBox MB_YESNO|MB_ICONSTOP "$(Failed)" /SD IDNO IDNO close
  ExecShell "open" "$LogPath"
  close:
  SetErrorLevel 1
  Quit
FunctionEnd

Section "-Install"
  ${If} $SkipLaunch == 1
    StrCpy $0 0
    Goto done
  ${EndIf}
  ${If} $GatewayPrepared != 1
    Call PrepareSetup
  ${EndIf}
  ${If} $ExtractTo == ""
    StrCpy $ProgressWindow 0
    ${IfNot} ${Silent}
      FindWindow $2 "#32770" "" $HWNDPARENT
      GetDlgItem $ProgressWindow $2 ${InstallProgressControl}
      ; Allocate the first quarter of the bar to NSIS extraction.
      SendMessage $ProgressWindow ${PBM_SETRANGE32} 0 ${SetupProgressMaximum}
    ${EndIf}
    ${If} $GatewayPrepared != 1
      Call CheckInstalled
      ${If} $0 == 0
        StrCpy $SkipLaunch 1
        Goto done
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ${If} $GatewayPrepared != 1
    Call ExtractSetupArchive
  ${EndIf}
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
  ${Else}
    StrCpy $1 "$1 -UsePreparedPayload -GatewayMode $GatewayMode"
  ${EndIf}
  DetailPrint "$(Installing)"
  ; The installer is a 32-bit program. Sysnative starts the 64-bit Windows PowerShell.
  nsExec::ExecToLog '${SetupPowerShell} ${SetupRelease} ${SetupTarget} -ProgressWindow $ProgressWindow -GatewayPortFile "$PLUGINSDIR\gateway-port.txt" -GatewayFirewallPendingFile "$PLUGINSDIR\gateway-firewall-pending.txt" $1 $Repair'
  Pop $0
  ${If} ${FileExists} "$PLUGINSDIR\gateway-port.txt"
    FileOpen $1 "$PLUGINSDIR\gateway-port.txt" r
    FileRead $1 $GatewayPort
    FileClose $1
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
    Call FailSetup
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
