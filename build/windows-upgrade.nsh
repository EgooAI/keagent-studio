; In-place upgrades only. Keep shortcuts and the old uninstall registration
; untouched until the new directory has passed verification.
Var upgradeRoot
Var upgradeTarget
Var upgradeStarted
!define /ifndef UPDATE_READY_ATTEMPTS 180

Function stopUpgrade
  ${If} $upgradeRoot != ""
    SetOutPath "$PLUGINSDIR"
    RMDir /r "$upgradeRoot\new"
    ; Never recursively remove the transaction root on failure. It may hold
    ; the only copy of the previous installation.
    RMDir "$upgradeRoot"
  ${EndIf}
  SetErrorLevel 2
  Quit
FunctionEnd

Function prepareUpgrade
  ; Only rotate a registered installation, never a drive root or junction.
  ${GetParent} "$INSTDIR" $1
  StrCmp $1 "" unsafeTarget
  IfFileExists "$INSTDIR\${UNINSTALL_FILENAME}" 0 unsafeTarget
  IfFileExists "$INSTDIR\resources\app.asar" 0 unsafeTarget
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR") i.r2'
  IntOp $2 $2 & 0x400
  StrCmp $2 0 allocate
unsafeTarget:
  ${If} $unattended != 1
    MessageBox MB_ICONSTOP "无法确认原安装目录，已停止更新。请检查安装路径和旧版文件。$\r$\n$INSTDIR"
  ${EndIf}
  Call stopUpgrade
allocate:
  ; A sibling on the same volume allows both renames without copying files.
  ${StdUtils.Rand} $2
  StrCpy $2 "$1\Wendujia-Update-$2"
  System::Call 'kernel32::CreateDirectoryW(w r2, p 0) i.r3'
  StrCmp $3 1 0 unavailable
  StrCpy $upgradeRoot "$2"
  StrCpy $upgradeTarget "$INSTDIR"
  StrCpy $INSTDIR "$upgradeRoot\new"
  ClearErrors
  SetOutPath "$INSTDIR"
  IfErrors unavailable
  Return
unavailable:
  ${If} $unattended != 1
    MessageBox MB_ICONSTOP "无法创建更新目录，旧版已保留。请检查磁盘空间和安装目录权限。"
  ${EndIf}
  Call stopUpgrade
FunctionEnd

; The source is the installer payload extracted by electron-builder. A copy
; reported as successful can still be missing a component at the destination.
!macro verifyUpdateFile relative
  IfFileExists "$INSTDIR\${relative}" 0 invalidPackage
  ${StdUtils.HashFile} $0 "SHA2-256" "$PLUGINSDIR\7z-out\${relative}"
  StrLen $1 $0
  StrCmp $1 64 0 invalidPackage
  ${StdUtils.HashFile} $1 "SHA2-256" "$INSTDIR\${relative}"
  StrCmp $0 $1 0 invalidPackage
!macroend

Function switchUpgrade
  SetOutPath "$PLUGINSDIR"
  IfFileExists "$INSTDIR\${UNINSTALL_FILENAME}" 0 invalidPackage
  !insertmacro verifyUpdateFile "${APP_EXECUTABLE_FILENAME}"
  !insertmacro verifyUpdateFile "resources\app.asar"
  !insertmacro verifyUpdateFile "resources\app-update.yml"
  !insertmacro verifyUpdateFile "resources\channels-runtime\channels-worker.exe"
  !insertmacro verifyUpdateFile "resources\channels-browser\chrome.exe"
  !insertmacro verifyUpdateFile "resources\framecraft-engine\framecraft-engine.exe"
  !insertmacro verifyUpdateFile "resources\media-tools\ffmpeg.exe"
  !insertmacro verifyUpdateFile "resources\media-tools\ffprobe.exe"

  StrCpy $INSTDIR "$upgradeTarget"
  ClearErrors
  Rename "$INSTDIR" "$upgradeRoot\previous"
  IfErrors unchanged
  Rename "$upgradeRoot\new" "$INSTDIR"
  IfErrors restore
  IfFileExists "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 undoSwitch
  IfFileExists "$INSTDIR\resources\app.asar" 0 undoSwitch

  ; Only an app-initiated restart may launch the app before setup finishes.
  ${If} ${isUpdated}
  ${AndIf} ${isForceRun}
    ${StdUtils.RandBytes} $3 32
    ${StdUtils.HashText} $4 "SHA2-256" "$3"
    ${StdUtils.ExecShellAsUser} $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "open" "--updated --wendujia-update=$4"
    StrCpy $5 0
    waitForDesktop:
      System::Call 'kernel32::WaitNamedPipeW(w "\\.\pipe\wendujia-update-$4", i 1) i.r6'
      StrCmp $6 1 desktopReady
      Sleep 250
      IntOp $5 $5 + 1
      IntCmp $5 ${UPDATE_READY_ATTEMPTS} undoSwitch waitForDesktop undoSwitch
    desktopReady:
      StrCpy $upgradeStarted 1
  ${EndIf}
  Return

undoSwitch:
  ClearErrors
  Rename "$INSTDIR" "$upgradeRoot\new"
  IfErrors recoveryNeeded
restore:
  ClearErrors
  Rename "$upgradeRoot\previous" "$INSTDIR"
  IfErrors recoveryNeeded
unchanged:
  ${If} $unattended != 1
    MessageBox MB_ICONSTOP "未能切换到新版，已保留旧版。请检查安全软件的拦截记录后重试。"
  ${EndIf}
  Call stopUpgrade
invalidPackage:
  ${If} $unattended != 1
    MessageBox MB_ICONSTOP "新版文件不完整，已保留旧版。请检查安全软件的拦截记录并重新下载。"
  ${EndIf}
  Call stopUpgrade
recoveryNeeded:
  ${If} $unattended != 1
    MessageBox MB_ICONSTOP "无法自动恢复原安装目录。旧版文件已保留，请联系技术支持。$\r$\n$upgradeRoot\previous"
  ${EndIf}
  Call stopUpgrade
FunctionEnd
