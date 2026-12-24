; Goldogram Node Relaunch — unique install identity.
; Firewall: TCP 18333 (P2P) and UDP 8334 (LAN discovery).

!macro closeRelaunchProcesses
  nsExec::ExecToLog 'taskkill /IM "Goldogram Node Relaunch.exe" /T'
  nsExec::ExecToLog 'taskkill /IM "goldogram-core.exe" /T'
  Sleep 800
!macroend

!macro relaunchStillRunning outVar
  StrCpy ${outVar} 0
  nsExec::ExecToStack 'cmd /C tasklist /FI "IMAGENAME eq Goldogram Node Relaunch.exe" | find /I "Goldogram Node Relaunch.exe"'
  Pop $0
  Pop $1
  ${if} $0 == 0
    StrCpy ${outVar} 1
  ${endif}
  nsExec::ExecToStack 'cmd /C tasklist /FI "IMAGENAME eq goldogram-core.exe" | find /I "goldogram-core.exe"'
  Pop $0
  Pop $1
  ${if} $0 == 0
    StrCpy ${outVar} 1
  ${endif}
!macroend

; Replaces the default electron-builder check. Never claim the app cannot be
; closed when neither the window nor goldogram-core.exe is running.
!macro customCheckAppRunning
  !insertmacro relaunchStillRunning $R7
  ${if} $R7 == 1
    DetailPrint "Closing Goldogram Node Relaunch and goldogram-core.exe"
    !insertmacro closeRelaunchProcesses
    !insertmacro relaunchStillRunning $R7
    ${if} $R7 == 1
      MessageBox MB_OK|MB_ICONEXCLAMATION "Goldogram Node Relaunch is still running.$\r$\nClose Goldogram Node Relaunch.exe and goldogram-core.exe, then run this installer again."
      Quit
    ${endif}
  ${endif}
!macroend

!macro customInit
  ; 2.1.0 installed per-user under the old Goldogram Node identity and used
  ; Goldogram Node Relaunch.exe. Uninstall that copy only when the relaunch
  ; executable is present, so the unrelated Goldogram Node 1.2.x app stays.
  ReadRegStr $R8 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\7324ea8a-d7c5-5864-b1ff-a06a08bf711e" UninstallString
  ReadRegStr $R9 HKCU "Software\7324ea8a-d7c5-5864-b1ff-a06a08bf711e" InstallLocation
  ${if} $R9 == ""
    StrCpy $R9 "$LOCALAPPDATA\Programs\goldogram-node"
  ${endif}
  ${if} ${FileExists} "$R9\Goldogram Node Relaunch.exe"
    DetailPrint "Found Goldogram Node Relaunch 2.1.0 in $R9"
    !insertmacro relaunchStillRunning $R7
    ${if} $R7 == 1
      !insertmacro closeRelaunchProcesses
    ${endif}
    ${if} $R8 != ""
      ExecWait '"$R8" /S /KEEP_APP_DATA _?=$R9'
    ${endif}
  ${endif}
!macroend

!macro customInstall
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="Goldogram Relaunch P2P 18333"'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="Goldogram Relaunch P2P 18333" dir=in action=allow protocol=TCP localport=18333'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="Goldogram Relaunch LAN 8334"'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="Goldogram Relaunch LAN 8334" dir=in action=allow protocol=UDP localport=8334'
!macroend

!macro customUnInstall
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="Goldogram Relaunch P2P 18333"'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="Goldogram Relaunch LAN 8334"'
!macroend
