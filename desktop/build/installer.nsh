; Leave nothing behind in Windows' startup list when the app is removed.
; (An update runs this too; the app puts the entry back the next time it starts.)
!macro customUnInstall
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "IamDJK Stream Notes"
!macroend
