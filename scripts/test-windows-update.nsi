; Exercise the upgrade in a test directory without registering an application.
Unicode true
RequestExecutionLevel user
Name "Update regression"
OutFile "${OUTPUT}\test.exe"
!include LogicLib.nsh
!include FileFunc.nsh
!include "${TEMPLATES}\include\StdUtils.nsh"
!addplugindir /x86-unicode "${PLUGINS}"
!define PRODUCT_NAME "温度家"
!define APP_EXECUTABLE_FILENAME "温度家.exe"
!define UNINSTALL_FILENAME "Uninstall 温度家.exe"
!define isUpdated '1 == 1'
!define isForceRun '$9 == "/S startup"'
!define UPDATE_READY_ATTEMPTS 8
!macro quitSuccess
  SetErrorLevel 0
  Quit
!macroend
!include "${PROJECT}\build\installer.nsh"
!include "${TEMPLATES}\include\extractAppPackage.nsh"
!insertmacro customHeader

Function .onInit
  ; The payload's main executable is a copy of this fixture. Simulate an
  ; app exiting immediately, without ever signalling readiness to NSIS.
  StrCmp $EXEFILE "test.exe" +2
  Quit
  !insertmacro customInit
FunctionEnd

Section
  InitPluginsDir
  StrCpy $INSTDIR "$EXEDIR\Program Files\keagent-studio"
  ${GetParameters} $9
  ${If} $9 == "/S legacy"
    StrCpy $5 "$INSTDIR\resources\channels-runtime\_internal\browser-probe.mp4"
  ${Else}
    StrCpy $5 ""
  ${EndIf}
  ${If} $5 != ""
    System::Call 'kernel32::CreateFileW(w r5, i 0x80000000, i 0, p 0, i 3, i 0, p 0) p.r6'
    ${If} $6 == -1
      SetErrorLevel 3
      Quit
    ${EndIf}
  ${EndIf}
  !insertmacro customBeforeAppCheck
  Call prepareUpgrade
  ${If} $9 == "/S copy"
    System::Call 'kernel32::CreateFileW(w "$INSTDIR\payload.bin", i 0x80000000, i 0, p 0, i 1, i 0, p 0) p.r6'
    StrCmp $6 -1 failedToLock
  ${EndIf}
  !insertmacro extractUsing7za "$EXEDIR\test.7z"
  ${If} $9 == "/S missing"
    Delete "$INSTDIR\resources\channels-runtime\channels-worker.exe"
  ${ElseIf} $9 == "/S corrupt"
    FileOpen $6 "$INSTDIR\resources\app.asar" w
    FileWrite $6 "bad"
    FileClose $6
  ${ElseIf} $9 == "/S switch"
    ; Block the second rename after the first has moved the old directory.
    System::Call 'kernel32::CreateFileW(w "$INSTDIR", i 0x80000000, i 3, p 0, i 3, i 0x02000000, p 0) p.r6'
    StrCmp $6 -1 failedToLock
  ${EndIf}
  Call switchUpgrade
  !insertmacro customInstall
  SetErrorLevel 0
  Quit
failedToLock:
  SetErrorLevel 3
  Quit
SectionEnd
