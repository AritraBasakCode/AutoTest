!macro customInstall
  WriteRegStr HKCU "Software\Classes\autotest-ai" "" "URL:AutoTest AI Pairing"
  WriteRegStr HKCU "Software\Classes\autotest-ai" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\autotest-ai\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr HKCU "Software\Classes\autotest-ai\shell\open\command" "" "$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\" $\"%1$\""
!macroend

!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\autotest-ai"
!macroend
