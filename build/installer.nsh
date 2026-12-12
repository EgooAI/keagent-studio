!define WENDUJIA_UPGRADE_HEADER "${__FILEDIR__}\windows-upgrade.nsh"

!macro customInit
  ; --updated hides the wizard, but an interactive update can still ask for
  ; help on error. An explicit /S must never wait for user input.
  ${If} ${Silent}
    StrCpy $unattended 1
  ${EndIf}
  ${If} ${isUpdated}
    SetSilent silent
  ${EndIf}
!macroend

!macro retryOrStop message
  ${If} $unattended != 1
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION|MB_SETFOREGROUND "${message}" IDRETRY retryInstallStep
  ${EndIf}
  Call stopUpgrade
  retryInstallStep:
!macroend

!macro customCopyFailed
  !insertmacro retryOrStop "安装文件写入失败。$\r$\n目标目录：$INSTDIR$\r$\n$\r$\n请检查安全软件的拦截记录、磁盘空间和目录写入权限，处理后点“重试”。"
!macroend

!macro customUninstallFailed
  !insertmacro retryOrStop "无法移除旧版温度家（错误 $R0）。$\r$\n安装目录：$installationDir$\r$\n$\r$\n请从系统托盘退出温度家，检查安全软件的拦截记录和目录写入权限后重试。"
!macroend

; Probe existing files without truncating them. The old uninstaller must be
; able to rename them before the new package can be copied into place.
!macro checkUpdateFile relativePath access
  StrCpy $0 "$INSTDIR\${relativePath}"
  ${If} ${FileExists} "$0"
    ; Share all, OPEN_EXISTING. Never request write access to the old video.
    System::Call 'kernel32::CreateFileW(w r0, i ${access}, i 7, p 0, i 3, i 0, p 0) p.r1 ?e'
    Pop $2
    ${If} $1 == -1
      Goto fileBusy
    ${EndIf}
    System::Call 'kernel32::CloseHandle(p r1)'
  ${EndIf}
!macroend

!macro customHeader
  !ifndef BUILD_UNINSTALLER
    Var unattended
    !include "${WENDUJIA_UPGRADE_HEADER}"
    Function waitForUpdateFiles
      StrCpy $3 0
    checkFiles:
      ; GENERIC_WRITE | DELETE for replacements, DELETE alone for the obsolete fixture.
      !insertmacro checkUpdateFile "${APP_EXECUTABLE_FILENAME}" 0x40010000
      !insertmacro checkUpdateFile "resources\app.asar" 0x40010000
      !insertmacro checkUpdateFile "resources\channels-browser\chrome.exe" 0x40010000
      !insertmacro checkUpdateFile "resources\channels-runtime\channels-worker.exe" 0x40010000
      !insertmacro checkUpdateFile "resources\channels-runtime\_internal\browser-probe.mp4" 0x10000
      ClearErrors
      Return
    fileBusy:
      ${If} $3 < 30
        IntOp $3 $3 + 1
        Sleep 500
        Goto checkFiles
      ${EndIf}
      !insertmacro retryOrStop "暂时无法替换以下文件（Windows 错误 $2）。$\r$\n$0$\r$\n$\r$\n请保存工作，从系统托盘退出温度家，关闭占用文件的程序后重试。如果仍然失败，请检查安全软件的拦截记录和目录写入权限。旧版尚未卸载。"
      Goto checkFiles
    FunctionEnd
  !endif
!macroend

!macro customBeforeAppCheck
  ; The final install path and Windows elevation are resolved at this point.
  Call waitForUpdateFiles
!macroend

!macro customPrepareUpgrade prepared
  ReadRegStr $0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "InstallLocation"
  ${If} $0 == $INSTDIR
  ${AndIf} ${FileExists} "$INSTDIR\*.*"
    Call prepareUpgrade
    Goto ${prepared}
  ${EndIf}
  ; A restart from the app must never fall back to uninstalling a different
  ; installation when the registered location is missing or inconsistent.
  ${If} ${isUpdated}
    ${If} $unattended != 1
      MessageBox MB_ICONSTOP "无法确认温度家的原安装位置，已停止更新。请检查安装目录后重试。"
    ${EndIf}
    Call stopUpgrade
  ${EndIf}
!macroend

!macro customFinishUpgrade
  ${If} $upgradeRoot != ""
    Call switchUpgrade
    SetOutPath "$INSTDIR"
  ${EndIf}
  !insertmacro cacheCurrentInstaller
!macroend

!macro customInstall
  ${If} $upgradeRoot != ""
    ; Registry and shortcuts now refer to the confirmed version.
    RMDir /r "$upgradeRoot\previous"
    RMDir "$upgradeRoot"
    ${If} $upgradeStarted == 1
      ; The template would otherwise launch the same update twice.
      !insertmacro quitSuccess
    ${EndIf}
  ${EndIf}
!macroend

!macro customPageAfterChangeDir
  !ifdef allowToChangeInstallationDirectory
    ; Only new destinations need the installer's application subfolder.
    !define /redef MUI_PAGE_CUSTOMFUNCTION_PRE keepExistingInstallDir
    Function keepExistingInstallDir
      ReadRegStr $0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "InstallLocation"
      ${If} $INSTDIR != $0
        Call instFilesPre
      ${EndIf}
    FunctionEnd
  !endif
!macroend
