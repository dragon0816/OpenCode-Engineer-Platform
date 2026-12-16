; OEP desktop installer. It carries the desktop release ZIP and its published SHA-256.
; Install-OEPDesktop.ps1 verifies and extracts the ZIP before running the
; existing Install-OEP.ps1 or Upgrade-OEP.ps1. Versions, data and rollback stay with those
; scripts, so there is no second installation lifecycle here.
;
; Build defines include VERSION, PAYLOAD, PAYLOAD_SHA256, MANIFEST_SHA256 and WINDOWS_SCRIPTS.
; "setup.exe /EXTRACT=<folder>" only extracts the release tree, for build verification.

Unicode true
ManifestDPIAware true
SetCompressor zlib
SetDatablockOptimize on
SetDateSave off
RequestExecutionLevel user
CRCCheck force
XPStyle on

!include MUI2.nsh
!include FileFunc.nsh
!include LogicLib.nsh
!include TextFunc.nsh
!include StrFunc.nsh
!include WinMessages.nsh
!include nsDialogs.nsh
${StrStr}

; NSIS 3.11's InstFiles progress control uses positions 0 through 30000.
!define InstallProgressControl 1004
!define NsisProgressMaximum 30000
!define SetupProgressMaximum 120000
!define NotifyOuterNext 0x408 ; NSIS WM_NOTIFY_OUTER_NEXT
!define PreflightTimeoutMs 18000
!define SetupPowerShell '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "$PLUGINSDIR\Install-OEPDesktop.ps1"'
!define SetupRelease '-Source "$PLUGINSDIR\release.zip" -PackageSha256 "${PAYLOAD_SHA256}" -ReleaseVersion "${VERSION}" -ManifestSha256 "${MANIFEST_SHA256}" -Log "$LogPath"'
!define SetupTarget '-SetupDirectory "$EXEDIR\." -InstallRoot "$INSTDIR\." -InstallerLanguage $LANGUAGE'
!ifdef COMPANY_GATEWAY_CONFIG
  !define SetupGateway "-EmbeddedGatewayConfig"
!else
  !define SetupGateway ""
!endif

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
!define MUI_CUSTOMFUNCTION_ABORT CancelGatewayPreflight
!define MUI_WELCOMEPAGE_TEXT "$(WelcomeText)"
!define MUI_COMPONENTSPAGE_NODESC
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "$(RunText)"
!define MUI_FINISHPAGE_RUN_FUNCTION LaunchOEP
!insertmacro MUI_PAGE_WELCOME
!define MUI_PAGE_CUSTOMFUNCTION_PRE ComponentsOpening
!define MUI_PAGE_CUSTOMFUNCTION_SHOW ComponentsShown
!insertmacro MUI_PAGE_COMPONENTS
Page custom ShowGatewayPreflight ConfirmGatewayInstall
!insertmacro MUI_PAGE_INSTFILES
!define MUI_PAGE_CUSTOMFUNCTION_SHOW ShowSetupResult
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE "TradChinese"
!insertmacro MUI_LANGUAGE "English"

LangString WelcomeText ${LANG_TRADCHINESE} "這會在你的帳號安裝或升級 OEP ${VERSION} 桌面版，不需要系統管理員權限。$\r$\n$\r$\n既有的 OEP 資料與設定（%LOCALAPPDATA%\OEP）會保留。升級前會自動備份，失敗時會自動回退。$\r$\n$\r$\n若升級或修復時 OEP 正在執行，安裝程式會在完成後重新開啟 OEP。"
LangString WelcomeText ${LANG_ENGLISH} "This installs or upgrades the OEP ${VERSION} desktop app for your account. No administrator rights are needed.$\r$\n$\r$\nExisting OEP data and settings (%LOCALAPPDATA%\OEP) are kept. Upgrades back up first and roll back automatically on failure.$\r$\n$\r$\nIf OEP is running during an upgrade or repair, setup reopens it when finished."
LangString ElevatedWarning ${LANG_TRADCHINESE} "OEP 只需一般權限安裝。以系統管理員身分執行可能讓 OEP 無法開啟。請關閉後直接雙擊安裝檔重新執行。$\r$\n$\r$\n按「確定」仍要繼續安裝，按「取消」結束。"
LangString ElevatedWarning ${LANG_ENGLISH} "OEP only needs normal user rights to install. Running setup as administrator can stop OEP from opening. Close setup and double-click the installer to run it again.$\r$\n$\r$\nSelect OK to install anyway, or Cancel to stop."
LangString RunText ${LANG_TRADCHINESE} "開啟 OEP"
LangString RunText ${LANG_ENGLISH} "Open OEP"
LangString InstalledText ${LANG_TRADCHINESE} "OEP 已安裝。"
LangString InstalledText ${LANG_ENGLISH} "OEP is installed."
LangString LanDeclinedText ${LANG_TRADCHINESE} "OEP 已安裝。未取得 Windows 系統管理員核准，LLM Gateway 已設為僅供這台電腦使用。"
LangString LanDeclinedText ${LANG_ENGLISH} "OEP is installed. Windows administrator approval was declined, so the LLM gateway was set up for this computer only."
LangString FirewallRemovalText ${LANG_TRADCHINESE} "可在「模型提供者」中移除 Gateway 的防火牆規則。"
LangString FirewallRemovalText ${LANG_ENGLISH} "You can remove the Gateway firewall rule in LLM Provider."
LangString FirewallUnknownText ${LANG_TRADCHINESE} "安裝程式無法確認 Gateway 的防火牆規則是否存在。可在 Windows 防火牆中檢查。"
LangString FirewallUnknownText ${LANG_ENGLISH} "Setup could not determine if the Gateway firewall rule exists. You can check in Windows Firewall."
LangString GatewayPortText ${LANG_TRADCHINESE} "內建 LLM Gateway 連接埠 $GatewayPort"
LangString GatewayPortText ${LANG_ENGLISH} "Built-in LLM gateway port $GatewayPort"
LangString GatewayReadyText ${LANG_TRADCHINESE} "LLM Gateway 已在連接埠 $GatewayPort 就緒，提供 $GatewayModelCount 個模型。"
LangString GatewayReadyText ${LANG_ENGLISH} "LLM gateway ready on port $GatewayPort with $GatewayModelCount models."
LangString GatewayRuntimeFailed ${LANG_TRADCHINESE} "LLM Gateway 的執行環境安裝失敗。"
LangString GatewayRuntimeFailed ${LANG_ENGLISH} "LLM gateway setup failed while installing the runtime."
LangString GatewayStopFailed ${LANG_TRADCHINESE} "LLM Gateway 無法停止先前啟動的程序。"
LangString GatewayStopFailed ${LANG_ENGLISH} "LLM gateway setup could not stop the previous gateway process."
LangString GatewayPortFailed ${LANG_TRADCHINESE} "LLM Gateway 找不到可用的連接埠。"
LangString GatewayPortFailed ${LANG_ENGLISH} "LLM gateway setup could not find a free port."
LangString GatewaySettingsMissing ${LANG_TRADCHINESE} "LLM Gateway 缺少上游服務或模型設定。"
LangString GatewaySettingsMissing ${LANG_ENGLISH} "LLM gateway setup could not find upstream and model settings."
LangString GatewaySettingsFailed ${LANG_TRADCHINESE} "LLM Gateway 無法寫入有效的 gateway.json。"
LangString GatewaySettingsFailed ${LANG_ENGLISH} "LLM gateway setup could not write valid gateway.json settings."
LangString GatewayRenderFailed ${LANG_TRADCHINESE} "LLM Gateway 無法產生模型服務設定。"
LangString GatewayRenderFailed ${LANG_ENGLISH} "LLM gateway setup could not generate the model service configuration."
LangString GatewaySignInFailed ${LANG_TRADCHINESE} "公司模型服務尚未登入。請連上公司網路後，在 OEP 的「設定 → 模型提供者 → 公司 Gateway」按「登入並啟動」。"
LangString GatewaySignInFailed ${LANG_ENGLISH} "You are not signed in to the company model service. Connect to the company network, then go to OEP Settings → LLM Provider → Company Gateway and select Sign in and start."
LangString GatewaySignInSecurityBlocked ${LANG_TRADCHINESE} "公司防毒軟體阻擋了 OEP 的背景工作。請聯絡 IT 確認阻擋原因，或更新至新版 OEP。"
LangString GatewaySignInSecurityBlocked ${LANG_ENGLISH} "Security software blocked an OEP background task. Ask your IT team to review the block or update OEP."
LangString GatewaySignInNoTicket ${LANG_TRADCHINESE} "Windows 目前沒有公司網域登入憑證。請連上公司網路或 VPN，按 Win+L 鎖定電腦，重新登入 Windows 後，再在 OEP 的「模型提供者」按「登入並啟動」。"
LangString GatewaySignInNoTicket ${LANG_ENGLISH} "Windows has no company domain sign-in credentials. Connect to the company network or VPN, press Win+L to lock the PC, sign back in to Windows, then select Sign in and start in OEP LLM Provider settings."
LangString GatewayStartFailed ${LANG_TRADCHINESE} "LLM Gateway 未能啟動並接受連線。"
LangString GatewayStartFailed ${LANG_ENGLISH} "The LLM gateway did not become ready."
LangString GatewayModelsFailed ${LANG_TRADCHINESE} "LLM Gateway 未能驗證已設定的模型清單。"
LangString GatewayModelsFailed ${LANG_ENGLISH} "LLM gateway setup could not verify the configured models."
LangString GatewayApplyFailed ${LANG_TRADCHINESE} "OEP 未能套用已驗證的 Gateway 連線。"
LangString GatewayApplyFailed ${LANG_ENGLISH} "OEP could not apply the verified gateway connection."
LangString AppSection ${LANG_TRADCHINESE} "OEP 桌面版"
LangString AppSection ${LANG_ENGLISH} "OEP desktop app"
LangString DesktopSection ${LANG_TRADCHINESE} "建立桌面捷徑（首次安裝）"
LangString DesktopSection ${LANG_ENGLISH} "Desktop shortcut (first installation)"
LangString Extracting ${LANG_TRADCHINESE} "步驟 1/6：正在準備安裝套件…"
LangString Extracting ${LANG_ENGLISH} "Step 1/6: Preparing the installation package…"
LangString Installing ${LANG_TRADCHINESE} "正在驗證並安裝 OEP，可能需要幾分鐘…"
LangString Installing ${LANG_ENGLISH} "Verifying and installing OEP. This can take a few minutes…"
LangString OpenSetupLog ${LANG_TRADCHINESE} "詳細資訊請見紀錄檔。$\r$\n$LogPath$\r$\n$\r$\n要現在開啟紀錄檔嗎？"
LangString OpenSetupLog ${LANG_ENGLISH} "See the setup log for details.$\r$\n$LogPath$\r$\n$\r$\nOpen the log now?"
LangString GatewayTitle ${LANG_TRADCHINESE} "選擇 LLM Gateway"
LangString GatewayTitle ${LANG_ENGLISH} "Choose an LLM gateway"
LangString FailedReason ${LANG_TRADCHINESE} "OEP 安裝或升級沒有完成。"
LangString FailedReason ${LANG_ENGLISH} "OEP setup did not complete."
LangString GatewayInstall ${LANG_TRADCHINESE} "安裝"
LangString GatewayInstall ${LANG_ENGLISH} "Install"
LangString GatewayInstallHint ${LANG_TRADCHINESE} "按一下「安裝」，或在按鈕上按 Enter 或空白鍵。"
LangString GatewayInstallHint ${LANG_ENGLISH} "Click Install, or focus it and press Enter or Space."
LangString GatewaySubtitle ${LANG_TRADCHINESE} "選擇 OEP 使用的 Gateway。"
LangString GatewaySubtitle ${LANG_ENGLISH} "Choose the gateway OEP will use."
LangString GatewayLocal ${LANG_TRADCHINESE} "安裝內建 Gateway，僅供這台電腦使用"
LangString GatewayLocal ${LANG_ENGLISH} "Install the built-in gateway for this computer only"
LangString GatewayLocalDetail ${LANG_TRADCHINESE} "無須系統管理員權限，也不會變更防火牆。"
LangString GatewayLocalDetail ${LANG_ENGLISH} "No firewall changes or administrator approval needed."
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
Var GatewayModelCount
Var GatewayMode
Var GatewayLocalRadio
Var GatewayLanRadio
Var GatewayRemoteRadio
Var GatewayInstallButton
Var GatewayRemoteLabel
Var GatewayRemoteInfo
Var GatewayPrepared
Var GatewayChoiceTouched
Var GatewayDefaultKnown
Var GatewayChangingFocus
Var InstallConfirmed
Var GatewayInputReady
Var PreflightProcess
Var PreflightStarted
Var PreflightPhase
Var PreflightPageOpened
Var ComponentsOpened
Var ComponentsShowMs
Var ArchiveStarted
Var SetupLogDisabled
Var Elevated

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
  ${If} $ExtractTo == ""
    Call WarnElevated
  ${EndIf}
FunctionEnd

; OEP is per-user (RequestExecutionLevel user). "Run as administrator" still elevates setup, and what setup starts
; then runs elevated too (DECISIONS 2026-12-16). Ask first, defaulting to Cancel. Silent installs only log it,
; here and in Install-OEPDesktop.ps1.
Function CheckElevation
  StrCpy $Elevated 0
  ; TOKEN_QUERY on the pseudo handle of this process; TokenElevation is class 20.
  System::Call 'advapi32::OpenProcessToken(p -1, i 8, *p .r1) i .r0'
  ${If} $0 != 0
    System::Call 'advapi32::GetTokenInformation(p r1, i 20, *i .r2, i 4, *i .r3) i .r0'
    ${If} $0 != 0
    ${AndIf} $2 != 0
      StrCpy $Elevated 1
    ${EndIf}
    System::Call 'kernel32::CloseHandle(p r1)'
  ${EndIf}
FunctionEnd

Function WarnElevated
  Call CheckElevation
  ${If} $Elevated != 1
    Return
  ${EndIf}
  Call SetupLogPath
  ${If} ${Silent}
    Push "warning: setup is running elevated (as administrator). OEP only needs normal user rights.$\r$\n"
    Call AppendSetupLog
    Return
  ${EndIf}
  MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "$(ElevatedWarning)" IDOK elevatedContinue
  Push "setup is running elevated (as administrator); the person cancelled setup at the warning$\r$\n"
  Call AppendSetupLog
  SetErrorLevel 2
  Quit
  elevatedContinue:
  Push "setup is running elevated (as administrator); the person chose to continue at the warning$\r$\n"
  Call AppendSetupLog
FunctionEnd

Section "$(AppSection)" SecApp
  SectionIn RO
SectionEnd

Section "$(DesktopSection)" SecDesktop
SectionEnd

Function SetupLogPath
  InitPluginsDir
  ${If} $LogPath == ""
    ${GetFileName} "$PLUGINSDIR" $0
    StrCpy $LogPath "$TEMP\OEP-setup-${VERSION}-$0.log"
  ${EndIf}
FunctionEnd

!macro ExtractEmbeddedGatewayConfig
  !ifdef COMPANY_GATEWAY_CONFIG
    ${If} $ExtractTo == ""
      File /oname=oep-gateway.json "${COMPANY_GATEWAY_CONFIG}"
    ${EndIf}
  !endif
!macroend

Function PrepareSetup
  Call SetupLogPath
  SetOutPath "$PLUGINSDIR"
  SetDetailsPrint none
  File "${WINDOWS_SCRIPTS}\Install-OEPDesktop.ps1"
  File "${WINDOWS_SCRIPTS}\OEP-Maintenance.ps1"
  !insertmacro ExtractEmbeddedGatewayConfig
  SetDetailsPrint both
FunctionEnd

Function ExtractSetupArchive
  DetailPrint "$(Extracting)"
  SetOutPath "$PLUGINSDIR"
  SetDetailsPrint none
  System::Call 'kernel32::GetTickCount() i .s'
  Pop $ArchiveStarted
  ; The published ZIP stores files without compression. Use zlib for a faster setup decode.
  File /oname=release.zip "${PAYLOAD}"
  System::Call 'kernel32::GetTickCount() i .r1'
  IntOp $1 $1 - $ArchiveStarted
  Push "setup timing nsis-payload: $1 ms$\r$\n"
  Call AppendSetupLog
  SetDetailsPrint both
FunctionEnd

Function CheckInstalled
  StrCpy $0 10
  ${If} $Repair == ""
    ; A matching version needs neither extraction nor PowerShell 7.
    nsExec::ExecToLog '${SetupPowerShell} -CheckOnly -Log "$LogPath" ${SetupTarget} -ReleaseVersion "${VERSION}" -ManifestSha256 "${MANIFEST_SHA256}" -ProgressWindow $ProgressWindow'
    Pop $0
  ${EndIf}
FunctionEnd

Function ComponentsOpening
  System::Call 'kernel32::GetTickCount() i .s'
  Pop $ComponentsOpened
FunctionEnd

Function ComponentsShown
  System::Call 'kernel32::GetTickCount() i .r0'
  IntOp $ComponentsShowMs $0 - $ComponentsOpened
FunctionEnd

Function InitialGatewayChoice
  StrCpy $GatewayMode "local"
  ${IfNot} ${FileExists} "$EXEDIR\oep-gateway.json"
    !ifdef COMPANY_GATEWAY_MODE
      StrCpy $GatewayMode "${COMPANY_GATEWAY_MODE}"
    !endif
    Return
  ${EndIf}
  ; Read the short mode field for the initial display. The worker validates the complete config.
  ClearErrors
  FileOpen $0 "$EXEDIR\oep-gateway.json" r
  ${If} ${Errors}
    Return
  ${EndIf}
  FileSeek $0 0 END $1
  ${If} $1 > 65536
    FileClose $0
    Return
  ${EndIf}
  FileSeek $0 0 SET
  StrCpy $4 0
  ${Do}
    ClearErrors
    FileRead $0 $1
    ${If} ${Errors}
      ${ExitDo}
    ${EndIf}
    ${If} $4 == 0
      ${StrStr} $1 $1 '$\"mode$\"'
      ${If} $1 == ""
        ${Continue}
      ${EndIf}
      StrCpy $1 $1 "" 6
      StrCpy $4 1
    ${EndIf}
    ${Do}
      StrCpy $2 $1 1
      ${If} $2 == " "
      ${OrIf} $2 == "$\t"
      ${OrIf} $2 == "$\r"
      ${OrIf} $2 == "$\n"
        StrCpy $1 $1 "" 1
        ${Continue}
      ${EndIf}
      ${If} $4 == 1
      ${AndIf} $2 == ":"
        StrCpy $4 2
        StrCpy $1 $1 "" 1
        ${Continue}
      ${EndIf}
      ${ExitDo}
    ${Loop}
    ${If} $1 == ""
      ${Continue}
    ${EndIf}
    ${If} $4 == 2
      StrCpy $2 $1 5
      StrCpy $3 $1 8
      ${If} $2 == '$\"lan$\"'
        StrCpy $GatewayMode "lan"
      ${ElseIf} $3 == '$\"remote$\"'
        StrCpy $GatewayMode "remote"
      ${EndIf}
    ${EndIf}
    ${ExitDo}
  ${Loop}
  FileClose $0
FunctionEnd

Function ShowGatewayPreflight
  ; Install or Back can be logged before the preflight timer sets the log path; an empty path would disable the log.
  Call SetupLogPath
  System::Call 'kernel32::GetTickCount() i .s'
  Pop $PreflightPageOpened
  StrCpy $InstallConfirmed 0
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Call SetupLogPath
    Call FailSetup
  ${EndIf}
  GetDlgItem $0 $HWNDPARENT 1
  EnableWindow $0 0
  ${If} $GatewayMode == ""
    Call InitialGatewayChoice
  ${EndIf}
  Call ShowGatewayChoices
  ${If} $GatewayPrepared != 1
    ${NSD_CreateTimer} PollGatewayPreflight 100
  ${EndIf}
  ; Input queued before the page is shown is not an activation of its Install control.
  System::Call 'kernel32::GetTickCount() i .s'
  Pop $GatewayInputReady
  nsDialogs::Show
FunctionEnd

Function StartGatewayPreflight
  ; This timer runs after nsDialogs has entered its message loop.
  Call SetupLogPath
  System::Call 'kernel32::GetTickCount() i .s'
  Pop $PreflightStarted
  StrCpy $0 "page displayed"
  Call LogGatewayPage
  StrCpy $0 "choices displayed"
  Call LogGatewayPage
  StrCpy $PreflightPhase "worker-startup"
  SetOutPath "$PLUGINSDIR"
  File "${WINDOWS_SCRIPTS}\Get-OEPDesktopGatewayChoice.ps1"
  File "${WINDOWS_SCRIPTS}\OEP-Maintenance.ps1"
  !insertmacro ExtractEmbeddedGatewayConfig
  StrCpy $0 "worker files prepared"
  Call LogGatewayPage
  StrCpy $0 '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "$PLUGINSDIR\Get-OEPDesktopGatewayChoice.ps1" -SetupDirectory "$EXEDIR\." ${SetupGateway} -Log "$PLUGINSDIR\gateway-preflight.log"'
  ; setup.exe is x86. STARTUPINFOW is 68 bytes, and PROCESS_INFORMATION is 16 bytes.
  System::Call '*(i 68, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0) p .r1'
  System::Alloc 16
  Pop $2
  System::Call 'kernel32::CreateProcessW(p 0, t r0, p 0, p 0, i 0, i 0x08000000, p 0, p 0, p r1, p r2) i .r3'
  ${If} $3 != 0
    System::Call '*$2(p .r4, p .r5)'
    StrCpy $PreflightProcess $4
    System::Call 'kernel32::CloseHandle(p r5)'
  ${EndIf}
  System::Free $1
  System::Free $2
  ${If} $3 == 0
    StrCpy $0 "could not start"
    Call LogGatewayPreflight
    ${NSD_KillTimer} PollGatewayPreflight
    Call UsePartialGatewayChoice
    Call FinishGatewayPreflight
    Return
  ${EndIf}
  StrCpy $0 "worker launched"
  Call LogGatewayPage
FunctionEnd

Function PollGatewayPreflight
  ; Let the native Cancel confirmation finish before changing pages or reporting an error.
  System::Call 'user32::IsWindowEnabled(p $HWNDPARENT) i .r0'
  ${If} $0 == 0
    Return
  ${EndIf}
  ${If} $PreflightProcess == ""
    Call StartGatewayPreflight
    ; Starting the worker blocks this page, for seconds on a slow PC. Input queued meanwhile
    ; was not aimed at a page that could respond, so Install ignores it.
    System::Call 'kernel32::GetTickCount() i .s'
    Pop $GatewayInputReady
    Return
  ${EndIf}
  Call ObserveGatewayPreflightPhase
  Call UsePartialGatewayChoice
  System::Call 'kernel32::WaitForSingleObject(p $PreflightProcess, i 0) i .r0'
  ${If} $0 == 258 ; WAIT_TIMEOUT
    System::Call 'kernel32::GetTickCount() i .r0'
    IntOp $1 $0 - $PreflightStarted
    ${If} $1 < ${PreflightTimeoutMs}
      Return
    ${EndIf}
    ; A slow worker never holds the page or the selected choice.
    System::Call 'kernel32::TerminateProcess(p $PreflightProcess, i 1)'
    StrCpy $0 "timed out"
  ${ElseIf} $0 == 0 ; WAIT_OBJECT_0
    System::Call 'kernel32::GetExitCodeProcess(p $PreflightProcess, *i .r0) i .r1'
    ${If} $1 == 0
      StrCpy $0 "could not read exit code"
    ${EndIf}
  ${Else}
    System::Call 'kernel32::TerminateProcess(p $PreflightProcess, i 1)'
    StrCpy $0 "could not read process state"
  ${EndIf}
  System::Call 'kernel32::CloseHandle(p $PreflightProcess)'
  StrCpy $PreflightProcess ""
  ${NSD_KillTimer} PollGatewayPreflight
  Call LogGatewayPreflight
  Call AppendGatewayPreflightLog
  ${If} $0 == 0
  ${AndIf} ${FileExists} "$PLUGINSDIR\gateway-choice.txt"
    FileOpen $0 "$PLUGINSDIR\gateway-choice.txt" r
    FileRead $0 $2
    FileRead $0 $1 ; local detail is reserved by the worker format
    FileRead $0 $GatewayRemoteInfo
    FileClose $0
    ${TrimNewLines} $2 $2
    ${If} $GatewayChoiceTouched != 1
      StrCpy $GatewayMode $2
    ${EndIf}
    ${TrimNewLines} $GatewayRemoteInfo $GatewayRemoteInfo
  ${EndIf}
  Call FinishGatewayPreflight
FunctionEnd

Function ObserveGatewayPreflightPhase
  ; Phase markers are append-only for this wizard. Check the newest possible phase first.
  ${If} ${FileExists} "$PLUGINSDIR\gateway-phase-write-choice"
    StrCpy $1 "write-choice"
  ${ElseIf} ${FileExists} "$PLUGINSDIR\gateway-phase-loopback-probe"
    StrCpy $1 "loopback-probe"
  ${ElseIf} ${FileExists} "$PLUGINSDIR\gateway-phase-loopback-health"
    StrCpy $1 "loopback-health"
  ${ElseIf} ${FileExists} "$PLUGINSDIR\gateway-phase-saved-address-lookup"
    StrCpy $1 "saved-address-lookup"
  ${ElseIf} ${FileExists} "$PLUGINSDIR\gateway-phase-saved-address-helper"
    StrCpy $1 "saved-address-helper"
  ${ElseIf} ${FileExists} "$PLUGINSDIR\gateway-phase-saved-address"
    StrCpy $1 "saved-address"
  ${ElseIf} ${FileExists} "$PLUGINSDIR\gateway-phase-builtin-settings"
    StrCpy $1 "builtin-settings"
  ${ElseIf} ${FileExists} "$PLUGINSDIR\gateway-phase-company-config"
    StrCpy $1 "company-config"
  ${Else}
    Return
  ${EndIf}
  ${If} $1 == $PreflightPhase
    Return
  ${EndIf}
  ${If} $PreflightPhase == "worker-startup"
    Push $1
    StrCpy $0 "worker began checking"
    Call LogGatewayPage
    Pop $1
  ${EndIf}
  StrCpy $PreflightPhase $1
FunctionEnd

Function UsePartialGatewayChoice
  ${If} $GatewayChoiceTouched == 1
    Return
  ${EndIf}
  StrCpy $2 "$PLUGINSDIR\gateway-company-mode.txt"
  ${If} ${FileExists} "$PLUGINSDIR\gateway-default-mode.txt"
    StrCpy $2 "$PLUGINSDIR\gateway-default-mode.txt"
  ${EndIf}
  ${If} ${FileExists} "$2"
    ClearErrors
    FileOpen $0 "$2" r
    ${IfNot} ${Errors}
      FileRead $0 $1
      FileClose $0
      ${If} $1 == "lan"
      ${OrIf} $1 == "remote"
      ${OrIf} $1 == "local"
        ${If} $2 == "$PLUGINSDIR\gateway-default-mode.txt"
          StrCpy $GatewayDefaultKnown 1
        ${EndIf}
        ${If} $GatewayMode != $1
          StrCpy $GatewayMode $1
          Call DisplayGatewaySelection
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndIf}
FunctionEnd

Function FinishGatewayPreflight
  StrCpy $GatewayPrepared 1
  ${If} $GatewayChoiceTouched != 1
    Call DisplayGatewaySelection
  ${EndIf}
  Call GatewayRemoteDetail
  ${NSD_SetText} $GatewayRemoteLabel $0
FunctionEnd

Function LogGatewayPage
  System::Call 'kernel32::GetTickCount() i .r1'
  IntOp $1 $1 - $PreflightPageOpened
  ${If} $0 == "page displayed"
    Push "setup components page: controls shown after $ComponentsShowMs ms$\r$\n"
    Call AppendSetupLog
  ${EndIf}
  Push "gateway setup page: $0 after $1 ms$\r$\n"
  Call AppendSetupLog
FunctionEnd

Function LogGatewayPreflight
  System::Call 'kernel32::GetTickCount() i .r1'
  IntOp $1 $1 - $PreflightStarted
  Push "gateway preflight wizard: $1 ms ($0, last phase: $PreflightPhase)$\r$\n"
  Call AppendSetupLog
FunctionEnd

Function AppendSetupLog
  ; Native timing lines are ASCII. FILE_APPEND_DATA writes at EOF and shares read, write and delete access.
  Exch $0
  Push $1
  Push $2
  Push $3
  ${If} $SetupLogDisabled != 1
    StrCpy $2 0
    ${Do}
      System::Call 'kernel32::CreateFileW(t "$LogPath", i 4, i 7, p 0, i 4, i 0x80, p 0) p .r1'
      ${If} $1 != -1
        StrLen $3 $0
        System::Call 'kernel32::WriteFile(p r1, m r0, i r3, *i .r2, p 0) i .r3'
        System::Call 'kernel32::CloseHandle(p r1)'
        ${If} $3 == 0
          StrCpy $SetupLogDisabled 1
        ${EndIf}
        ${ExitDo}
      ${EndIf}
      IntOp $2 $2 + 1
      ${If} $2 >= 3
        StrCpy $SetupLogDisabled 1
        ${ExitDo}
      ${EndIf}
      Sleep 40
    ${Loop}
  ${EndIf}
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

Function AppendGatewayPreflightLog
  ; The worker writes separately so logging cannot contend with the wizard while it is checking.
  ClearErrors
  FileOpen $2 "$PLUGINSDIR\gateway-preflight.log" r
  ${IfNot} ${Errors}
    ${Do}
      ClearErrors
      FileRead $2 $1
      ${If} ${Errors}
        ${ExitDo}
      ${EndIf}
      Push $1
      Call AppendSetupLog
    ${Loop}
    FileClose $2
  ${EndIf}
FunctionEnd

Function CancelGatewayPreflight
  ${NSD_KillTimer} PollGatewayPreflight
  ${If} $PreflightProcess != ""
    System::Call 'kernel32::TerminateProcess(p $PreflightProcess, i 1)'
    System::Call 'kernel32::CloseHandle(p $PreflightProcess)'
    StrCpy $PreflightProcess ""
    StrCpy $0 "cancelled"
    Call LogGatewayPreflight
    Call AppendGatewayPreflightLog
  ${EndIf}
FunctionEnd

Function ShowGatewayChoices
  !insertmacro MUI_HEADER_TEXT "$(GatewayTitle)" "$(GatewaySubtitle)"
  ${NSD_CreateRadioButton} 0 0 100% 12u "$(GatewayLocal)"
  Pop $GatewayLocalRadio
  ${NSD_CreateLabel} 12u 14u 92% 23u "$(GatewayLocalDetail)"
  Pop $0
  ${NSD_CreateRadioButton} 0 38u 100% 12u "$(GatewayLan)"
  Pop $GatewayLanRadio
  ${NSD_CreateLabel} 12u 52u 92% 32u "$(GatewayLanDetail)"
  Pop $0
  ${NSD_CreateRadioButton} 0 85u 100% 12u "$(GatewayRemote)"
  Pop $GatewayRemoteRadio
  Call GatewayRemoteDetail
  ${NSD_CreateLabel} 12u 99u 92% 24u "$0"
  Pop $GatewayRemoteLabel
  Call DisplayGatewaySelection
  ${NSD_CreateLabel} 0 125u 70% 14u "$(GatewayInstallHint)"
  Pop $0
  ${NSD_CreateButton} 72% 124u 28% 15u "$(GatewayInstall)"
  Pop $GatewayInstallButton
  ${NSD_OnClick} $GatewayInstallButton ClickGatewayInstall
  GetFunctionAddress $0 LeaveGatewayPage
  nsDialogs::OnBack $0
  GetDlgItem $0 $HWNDPARENT 3
  EnableWindow $0 1
  Call FocusGatewaySelection
  ${NSD_OnClick} $GatewayLocalRadio TouchGatewayChoice
  ${NSD_OnClick} $GatewayLanRadio TouchGatewayChoice
  ${NSD_OnClick} $GatewayRemoteRadio TouchGatewayChoice
FunctionEnd

Function GatewayRemoteDetail
  ${If} $GatewayRemoteInfo == "existing"
    StrCpy $0 "$(GatewayRemoteExisting)"
  ${ElseIf} $GatewayRemoteInfo == "remote"
    StrCpy $0 "$(GatewayRemoteKeep)"
  ${Else}
    StrCpy $0 "$(GatewayRemoteNew)"
  ${EndIf}
FunctionEnd

Function DisplayGatewaySelection
  ${NSD_Uncheck} $GatewayLocalRadio
  ${NSD_Uncheck} $GatewayLanRadio
  ${NSD_Uncheck} $GatewayRemoteRadio
  ${If} $GatewayMode == "lan"
    ${NSD_Check} $GatewayLanRadio
  ${ElseIf} $GatewayMode == "remote"
    ${NSD_Check} $GatewayRemoteRadio
  ${Else}
    ${NSD_Check} $GatewayLocalRadio
  ${EndIf}
  System::Call 'user32::GetFocus() p .r0'
  ${If} $0 == $GatewayLocalRadio
  ${OrIf} $0 == $GatewayLanRadio
  ${OrIf} $0 == $GatewayRemoteRadio
    Call FocusGatewaySelection
  ${EndIf}
FunctionEnd

Function FocusGatewaySelection
  StrCpy $0 $GatewayLocalRadio
  ${If} $GatewayMode == "lan"
    StrCpy $0 $GatewayLanRadio
  ${ElseIf} $GatewayMode == "remote"
    StrCpy $0 $GatewayRemoteRadio
  ${EndIf}
  ; Windows may send a button notification while focus is being assigned.
  StrCpy $GatewayChangingFocus 1
  System::Call 'user32::SetFocus(p r0)'
  StrCpy $GatewayChangingFocus 0
FunctionEnd

Function TouchGatewayChoice
  Pop $0
  ${If} $GatewayChangingFocus == 1
    Return
  ${EndIf}
  StrCpy $GatewayChoiceTouched 1
  Call SaveGatewayChoice
FunctionEnd

Function LeaveGatewayPage
  ${NSD_KillTimer} PollGatewayPreflight
  StrCpy $0 "left by Back"
  Call LogGatewayPage
  Call SaveGatewayChoice
FunctionEnd

Function ClickGatewayInstall
  Pop $0
  ; GetMessageTime is the time of the input that produced this click. Input from before the
  ; page could respond, such as a click or key queued while the worker was being started,
  ; must not confirm the installation.
  System::Call 'user32::GetMessageTime() i .r2'
  IntOp $2 $GatewayInputReady - $2
  ${If} $2 > 0
    StrCpy $0 "ignored an Install activation queued $2 ms before the page accepted input"
    Call LogGatewayPage
    Return
  ${EndIf}
  ; A dialog can synthesize BN_CLICKED for Return. Only accept Return while Install has focus.
  System::Call 'user32::GetKeyState(i 0x0D) i .r0'
  IntOp $0 $0 & 0x8000
  ${If} $0 != 0
    System::Call 'user32::GetFocus() p .r1'
    ${If} $1 != $GatewayInstallButton
      Return
    ${EndIf}
  ${EndIf}
  ${If} $InstallConfirmed == 0
    StrCpy $InstallConfirmed 1
    ${If} $0 != 0
      StrCpy $0 "left by Install (Return)"
    ${Else}
      StrCpy $0 "left by Install (click or Space)"
    ${EndIf}
    Call LogGatewayPage
    Call CancelGatewayPreflight
    System::Call 'user32::PostMessageW(p $HWNDPARENT, i ${NotifyOuterNext}, p 1, p 0)'
  ${EndIf}
FunctionEnd

Function ConfirmGatewayInstall
  ${If} $InstallConfirmed != 1
    Abort
  ${EndIf}
  Call SaveGatewayChoice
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
  StrCpy $2 "$(FailedReason)"
  ${If} ${FileExists} "$PLUGINSDIR\setup-failure.txt"
    StrCpy $1 ""
    FileOpen $0 "$PLUGINSDIR\setup-failure.txt" r
    FileReadUTF16LE $0 $1
    FileClose $0
    ${If} $1 != ""
      StrCpy $2 "$2$\r$\n$\r$\n$1"
    ${EndIf}
  ${EndIf}
  ${If} $SetupLogDisabled != 1
  ${AndIf} ${FileExists} "$LogPath"
  ${AndIfNot} ${FileExists} "$PLUGINSDIR\setup-failure.txt.no-log"
    MessageBox MB_YESNO|MB_ICONSTOP "$2$\r$\n$\r$\n$(OpenSetupLog)" /SD IDNO IDNO close
    ExecShell "open" "$LogPath"
  ${Else}
    MessageBox MB_OK|MB_ICONSTOP "$2" /SD IDOK
  ${EndIf}
  close:
  SetErrorLevel 1
  Quit
FunctionEnd

Section "-Install"
  ${IfNot} ${Silent}
  ${AndIf} $InstallConfirmed != 1
    Call FailSetup
  ${EndIf}
  ${If} $SkipLaunch == 1
    StrCpy $0 0
    Goto done
  ${EndIf}
  Call PrepareSetup
  ${If} $ExtractTo == ""
    StrCpy $ProgressWindow 0
    ${IfNot} ${Silent}
      FindWindow $2 "#32770" "" $HWNDPARENT
      GetDlgItem $ProgressWindow $2 ${InstallProgressControl}
      ; Allocate the first quarter of the bar to NSIS extraction.
      SendMessage $ProgressWindow ${PBM_SETRANGE32} 0 ${SetupProgressMaximum}
    ${EndIf}
    ; Interactive Install confirms a choice even when the preflight has not returned.
    ${If} ${Silent}
      Call CheckInstalled
      ${If} $0 == 0
        StrCpy $SkipLaunch 1
        Goto done
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Call ExtractSetupArchive
  ${If} $ExtractTo != ""
    nsExec::ExecToLog '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "$PLUGINSDIR\Install-OEPDesktop.ps1" -Source "$PLUGINSDIR\release.zip" -PackageSha256 "${PAYLOAD_SHA256}" -ManifestSha256 "${MANIFEST_SHA256}" -ReleaseVersion "${VERSION}" -Log "$LogPath" -ExtractTo "$ExtractTo"'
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
  ${ElseIf} $GatewayChoiceTouched == 1
  ${OrIf} $GatewayDefaultKnown == 1
    StrCpy $1 "$1 -GatewayMode $GatewayMode"
  ${EndIf}
  DetailPrint "$(Installing)"
  ; The installer is a 32-bit program. Sysnative starts the 64-bit Windows PowerShell.
  ; Keep the command within NSIS's string limit by deriving the result paths in PowerShell.
  nsExec::ExecToLog '${SetupPowerShell} $1 $Repair -NativeWizard ${SetupRelease} ${SetupTarget} ${SetupGateway} -ProgressWindow $ProgressWindow'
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
  Call ReadGatewaySetupResult
  ${If} $LanDeclined == 1
    StrCpy $0 "$(LanDeclinedText)"
  ${ElseIf} $1 != ""
  ${OrIf} $GatewayPort != ""
  ${OrIf} ${FileExists} "$PLUGINSDIR\gateway-firewall-pending.txt"
    StrCpy $0 "$(InstalledText)"
  ${Else}
    ${NSD_GetText} $mui.FinishPage.Text $0
  ${EndIf}
  ${If} $1 != ""
    StrCpy $0 "$0$\r$\n$1"
  ${ElseIf} $GatewayPort != ""
    StrCpy $0 "$0$\r$\n$(GatewayPortText)"
  ${EndIf}
  ${If} ${FileExists} "$PLUGINSDIR\gateway-firewall-pending.txt"
    ClearErrors
    FileOpen $2 "$PLUGINSDIR\gateway-firewall-pending.txt" r
    ${IfNot} ${Errors}
      FileRead $2 $1
      FileClose $2
      ${If} $1 == "unknown"
        StrCpy $0 "$0$\r$\n$(FirewallUnknownText)"
      ${ElseIf} $1 == "pending"
        StrCpy $0 "$0$\r$\n$(FirewallRemovalText)"
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ${NSD_SetText} $mui.FinishPage.Text $0
FunctionEnd

Function ReadGatewaySetupResult
  StrCpy $1 ""
  ${IfNot} ${FileExists} "$PLUGINSDIR\gateway-setup-result.txt"
    Return
  ${EndIf}
  FileOpen $2 "$PLUGINSDIR\gateway-setup-result.txt" r
  FileRead $2 $1
  ${TrimNewLines} $1 $1
  ${If} $1 == "ready"
    FileRead $2 $GatewayPort
    FileRead $2 $GatewayModelCount
    ${TrimNewLines} $GatewayPort $GatewayPort
    ${TrimNewLines} $GatewayModelCount $GatewayModelCount
  ${EndIf}
  FileClose $2
  ${Switch} $1
    ${Case} "ready"
      StrCpy $1 "$(GatewayReadyText)"
      ${Break}
    ${Case} "runtime-missing"
    ${Case} "runtime-failed"
      StrCpy $1 "$(GatewayRuntimeFailed)"
      ${Break}
    ${Case} "stop-failed"
      StrCpy $1 "$(GatewayStopFailed)"
      ${Break}
    ${Case} "port-failed"
      StrCpy $1 "$(GatewayPortFailed)"
      ${Break}
    ${Case} "settings-missing"
      StrCpy $1 "$(GatewaySettingsMissing)"
      ${Break}
    ${Case} "settings-failed"
    ${Case} "settings-invalid"
      StrCpy $1 "$(GatewaySettingsFailed)"
      ${Break}
    ${Case} "render-failed"
      StrCpy $1 "$(GatewayRenderFailed)"
      ${Break}
    ${Case} "sign-in-failed"
      StrCpy $1 "$(GatewaySignInFailed)"
      ${Break}
    ${Case} "sign-in-security-blocked"
      StrCpy $1 "$(GatewaySignInSecurityBlocked)"
      ${Break}
    ${Case} "sign-in-no-ticket"
      StrCpy $1 "$(GatewaySignInNoTicket)"
      ${Break}
    ${Case} "start-failed"
      StrCpy $1 "$(GatewayStartFailed)"
      ${Break}
    ${Case} "models-failed"
      StrCpy $1 "$(GatewayModelsFailed)"
      ${Break}
    ${Case} "apply-failed"
      StrCpy $1 "$(GatewayApplyFailed)"
      ${Break}
    ${Default}
      StrCpy $1 ""
  ${EndSwitch}
FunctionEnd

Function LaunchOEP
  ${If} $SkipLaunch != 1
    nsExec::ExecToLog '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "$PLUGINSDIR\Install-OEPDesktop.ps1" -LaunchInstalled -Log "$LogPath" -InstallRoot "$INSTDIR\."'
    Pop $0
  ${EndIf}
FunctionEnd
