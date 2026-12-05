!macro customInit
  ; The running app has already confirmed the update. Use its registered directory.
  ${If} ${isUpdated}
    SetSilent silent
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
