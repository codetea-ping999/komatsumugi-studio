; Creative AI Studio - Windows (NSIS) installer hooks.
;
; Wired in through bundle.windows.nsis.installerHooks in tauri.conf.json.
; The installer itself stays dumb and fast: it never runs pip, never downloads
; multi-gigabyte wheels, and never blocks on the network. All it adds on top of
; the stock Tauri NSIS script is a Start Menu entry that runs the first-run
; backend provisioning script (bootstrap\bootstrap.ps1).
;
; Keep this file ASCII-only: it is assembled into the generated NSIS script and
; a stray encoding here is much harder to debug than an English shortcut name.

; bundle.resources entries land directly under $INSTDIR (so the map target
; "bootstrap/bootstrap.ps1" becomes $INSTDIR\bootstrap\bootstrap.ps1), and the
; installed binary keeps its Cargo package name rather than productName --
; ${MAINBINARYNAME} is the define the Tauri NSIS template sets for it. Both were
; verified against an actual install; do not "tidy" them into $INSTDIR\resources
; or "$INSTDIR\Creative AI Studio.exe".
!macro NSIS_HOOK_POSTINSTALL
  DetailPrint "Registering the first-run backend setup entry..."
  CreateShortcut "$SMPROGRAMS\Creative AI Studio Setup.lnk" \
    "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" \
    '-NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\bootstrap\bootstrap.ps1"' \
    "$INSTDIR\${MAINBINARYNAME}.exe" 0 SW_SHOWNORMAL "" \
    "Install the Creative AI Studio generation backend (first run only)"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Remove the entries this installer owns. The provisioned runtime under
  ; %LOCALAPPDATA%\CreativeAIStudio is deliberately left in place: it holds the
  ; user's data/, outputs/ and downloaded model weights, which an uninstall of
  ; the UI shell must not destroy. docs/release/installer.md documents how to
  ; remove it by hand.
  Delete "$SMPROGRAMS\Creative AI Studio Setup.lnk"
  Delete "$SMPROGRAMS\Creative AI Studio Backend.lnk"
!macroend
