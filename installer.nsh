; Goldogram Node Relaunch — unique install identity.
; Firewall: TCP 18333 (real P2P listen port) and UDP 8334 (LAN discovery).
; Gateway TCP 18433 is opened by the app only when Serve phones is on.

; Scan tasklist CSV. Do not use tasklist /FI or find /I: some tasklist builds
; truncate long image names, and a failed find pipe looks like "not running".
!macro haystackHasNeedle hay needle outVar
  StrCpy ${outVar} 0
  StrLen $R5 "${needle}"
  StrLen $R6 "${hay}"
  StrCpy $R4 0
  ${Do}
    ${If} $R4 >= $R6
      ${Break}
    ${EndIf}
    StrCpy $R3 "${hay}" $R5 $R4
    ${If} $R3 == "${needle}"
      StrCpy ${outVar} 1
      ${Break}
    ${EndIf}
    IntOp $R4 $R4 + 1
  ${Loop}
!macroend

!macro closeRelaunchProcesses
  ; /F closes the window when a plain taskkill /IM reports the process missing
  ; while it is still open. /T also stops goldogram-core.exe.
  nsExec::ExecToLog 'taskkill /F /IM "Goldogram Node Relaunch.exe" /T'
  nsExec::ExecToLog 'taskkill /F /IM "goldogram-core.exe" /T'
  Sleep 800
!macroend

!macro relaunchStillRunning outVar
  StrCpy ${outVar} 0
  nsExec::ExecToLog 'cmd /C tasklist /FO CSV /NH > "$TEMP\goldogram-relaunch-tasklist.csv"'
  ClearErrors
  FileOpen $R0 "$TEMP\goldogram-relaunch-tasklist.csv" r
  ${IfNot} ${Errors}
    ${Do}
      FileRead $R0 $1
      ${If} ${Errors}
        ${Break}
      ${EndIf}
      !insertmacro haystackHasNeedle $1 "Goldogram Node Relaunch.exe" $R2
      ${If} $R2 == 1
        StrCpy ${outVar} 1
      ${EndIf}
      !insertmacro haystackHasNeedle $1 "goldogram-core.exe" $R2
      ${If} $R2 == 1
        StrCpy ${outVar} 1
      ${EndIf}
    ${Loop}
    FileClose $R0
  ${EndIf}
  Delete "$TEMP\goldogram-relaunch-tasklist.csv"
!macroend

; Replaces the default electron-builder check. Never claim the app cannot be
; closed when neither the window nor goldogram-core.exe is running.
!macro customCheckAppRunning
  !insertmacro relaunchStillRunning $R7
  ${If} $R7 == 1
    DetailPrint "Closing Goldogram Node Relaunch and goldogram-core.exe"
    !insertmacro closeRelaunchProcesses
    !insertmacro relaunchStillRunning $R7
    ${If} $R7 == 1
      MessageBox MB_OK|MB_ICONEXCLAMATION "Goldogram Node Relaunch is still running.$\r$\nClose Goldogram Node Relaunch.exe and goldogram-core.exe, then run this installer again."
      Quit
    ${EndIf}
  ${EndIf}
!macroend

!macro customInit
  ; 2.1.0 installed per-user under the old Goldogram Node identity and used
  ; Goldogram Node Relaunch.exe. Uninstall that copy only when the relaunch
  ; executable is present, so the unrelated Goldogram Node 1.2.x app stays.
  ReadRegStr $R1 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\7324ea8a-d7c5-5864-b1ff-a06a08bf711e" UninstallString
  ReadRegStr $R9 HKCU "Software\7324ea8a-d7c5-5864-b1ff-a06a08bf711e" InstallLocation
  ${If} $R9 == ""
    StrCpy $R9 "$LOCALAPPDATA\Programs\goldogram-node"
  ${EndIf}
  ${If} ${FileExists} "$R9\Goldogram Node Relaunch.exe"
    DetailPrint "Found Goldogram Node Relaunch 2.1.0 in $R9"
    !insertmacro relaunchStillRunning $R7
    ${If} $R7 == 1
      !insertmacro closeRelaunchProcesses
    ${EndIf}
    ${If} $R1 != ""
      ExecWait '"$R1" /S /KEEP_APP_DATA _?=$R9'
    ${EndIf}
    ; If the 2.1.0 uninstaller left the relaunch exe behind, remove only that
    ; old install directory. The FileExists check above already required
    ; Goldogram Node Relaunch.exe, so the unrelated Goldogram Node 1.2.x app stays.
    ${If} ${FileExists} "$R9\Goldogram Node Relaunch.exe"
      RMDir /r "$R9"
      DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\7324ea8a-d7c5-5864-b1ff-a06a08bf711e"
      DeleteRegKey HKCU "Software\7324ea8a-d7c5-5864-b1ff-a06a08bf711e"
    ${EndIf}
  ${EndIf}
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
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="Goldogram Relaunch Gateway 18433"'
!macroend
