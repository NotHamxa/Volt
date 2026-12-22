!macro customInstall
!macroend

!macro customUnInstall
  ; Remove startup entry
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Volt"
  ; Remove "Ask AI" from Explorer's right-click menu
  DeleteRegKey HKCU "Software\Classes\*\shell\AskVoltAI"
  DeleteRegKey HKCU "Software\Classes\Directory\shell\AskVoltAI"
!macroend
