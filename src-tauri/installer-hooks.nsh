; Hooks for Tauri's NSIS installer template (bundle.windows.nsis.installerHooks).
;
; When another version is installed, the template preselects "Uninstall before
; installing". That runs the old uninstaller, which deletes the desktop and Start
; menu shortcuts and their pins. Preselect "Do not uninstall" instead: installing
; over the old version keeps them. Reinstalling the same version is unchanged,
; because its second choice removes the app.
!define MUI_CUSTOMFUNCTION_GUIINIT CardbeKeepShortcuts

; The template includes this file before it declares $ReinstallPageCheck, and only
; expands hooks inside sections, so close the section to define the function. The
; build fails if a Tauri update renames the variable.
!macro NSIS_HOOK_POSTINSTALL
  SectionEnd

  Function CardbeKeepShortcuts
    Push $0
    ReadRegStr $0 SHCTX "${UNINSTKEY}" "DisplayVersion"
    ${If} $0 != ""
    ${AndIf} $0 != "${VERSION}"
      StrCpy $ReinstallPageCheck 2
    ${EndIf}
    Pop $0
  FunctionEnd

  Section
!macroend
