; ============================================================================
; Unified Shiba Suite Installer UI & Localized Shortcuts for ShibaFont (小柴字体)
; Spec: 646x180 (@100% DPI) top full-bleed hero banner + pure white content area
;       + clean 48px action footer, matching ShibaPPT / ShibaPPTX / ShibaCAD.
; ============================================================================

!define SHIBA_ZH_SHORTCUT_NAME "小柴字体"
!define SHIBA_ZH_WIN_TITLE "安装 - 小柴字体 (ShibaFont)"
!define SHIBA_EN_WIN_TITLE "Setup - ShibaFont"
!define SHIBA_ZH_INSTALLING_TITLE "正在安装 小柴字体 (ShibaFont)"
!define SHIBA_EN_INSTALLING_TITLE "Installing ShibaFont"
!define SHIBA_HERO_ASSET_DIR "${TAURIDIR}\installer"
!define SHIBA_LANG_SIMPCHINESE 2052

; UI layout variables (all scaled dynamically for PerMonitorV2 DPI)
Var ShibaDpi
Var ShibaWinW
Var ShibaHeroH
Var ShibaContentH
Var ShibaBarH
Var ShibaPadX
Var ShibaPadTop
Var ShibaInnerW
Var ShibaTitleH
Var ShibaSubH
Var ShibaHeroCtrl
Var ShibaHeroBmp
Var ShibaContentBg
Var ShibaTitleFont

; Hook MUI2 GUI initialization + Welcome page show/leave
!define MUI_CUSTOMFUNCTION_GUIINIT ShibaHeroGuiInit
!define MUI_PAGE_CUSTOMFUNCTION_SHOW ShibaHeroLayoutWelcome
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE ShibaHeroLeaveWelcome

; Helper: scale logical 96-DPI pixels -> physical pixels (rounded)
!macro ShibaScale outVar logicalPx
  IntOp ${outVar} ${logicalPx} * $ShibaDpi
  IntOp ${outVar} ${outVar} + 48
  IntOp ${outVar} ${outVar} / 96
!macroend

; Helper: hide and park a legacy outer control off-screen so MUI2 never restores it
!macro ShibaParkOuterCtrl ctrlId
  GetDlgItem $R0 $HWNDPARENT ${ctrlId}
  ${If} $R0 != 0
    System::Call 'user32::SetWindowPos(p $R0, p 0, i -2000, i -2000, i 0, i 0, i 0x0094)' ; SWP_NOZORDER|SWP_NOACTIVATE|SWP_HIDEWINDOW
  ${EndIf}
!macroend

Function ShibaHeroGuiInit
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  Push $R0
  Push $R1
  Push $R2

  ; 1. Detect window DPI (PerMonitorV2 aware; fallback to screen DC LOGPIXELSX)
  System::Call 'user32::GetDpiForWindow(p $HWNDPARENT) i .r0'
  ${If} $0 <= 0
    System::Call 'user32::GetDC(p $HWNDPARENT) p .r1'
    System::Call 'gdi32::GetDeviceCaps(p r1, i 88) i .r0'
    System::Call 'user32::ReleaseDC(p $HWNDPARENT, p r1)'
  ${EndIf}
  ${If} $0 <= 0
    StrCpy $0 96
  ${EndIf}
  StrCpy $ShibaDpi $0

  ; 2. Compute unified Shiba Suite layout metrics (646x180 hero + 228 content + 48 footer)
  !insertmacro ShibaScale $ShibaWinW 646
  !insertmacro ShibaScale $ShibaHeroH 180
  !insertmacro ShibaScale $ShibaContentH 228
  !insertmacro ShibaScale $ShibaBarH 48
  !insertmacro ShibaScale $ShibaPadX 28
  !insertmacro ShibaScale $ShibaPadTop 18
  !insertmacro ShibaScale $ShibaTitleH 26
  !insertmacro ShibaScale $ShibaSubH 20
  IntOp $R0 $ShibaPadX * 2
  IntOp $ShibaInnerW $ShibaWinW - $R0

  ; Total client height
  IntOp $1 $ShibaHeroH + $ShibaContentH
  IntOp $1 $1 + $ShibaBarH

  ; 3. Compute exact outer frame size via AdjustWindowRectEx and center in work area
  System::Call 'user32::GetWindowLongW(p $HWNDPARENT, i -16) i .r2' ; GWL_STYLE
  System::Call 'user32::GetWindowLongW(p $HWNDPARENT, i -20) i .r3' ; GWL_EXSTYLE
  System::Call '*(i 0, i 0, i $ShibaWinW, i $1) p .r4'
  System::Call 'user32::AdjustWindowRectEx(p r4, i r2, i 0, i r3)'
  System::Call '*$4(i .r5, i .r6, i .r7, i .R0)'
  System::Free $4
  IntOp $5 $7 - $5 ; outerW
  IntOp $6 $R0 - $6 ; outerH

  ; Work area rect (SPI_GETWORKAREA = 0x0030)
  System::Call '*(i 0, i 0, i 0, i 0) p .r4'
  System::Call 'user32::SystemParametersInfoW(i 0x0030, i 0, p r4, i 0)'
  System::Call '*$4(i .r7, i .R0, i .R1, i .R2)'
  System::Free $4
  IntOp $R1 $R1 - $7 ; workW
  IntOp $R2 $R2 - $R0 ; workH
  IntOp $R1 $R1 - $5
  IntOp $R1 $R1 / 2
  IntOp $R1 $R1 + $7 ; centerX
  IntOp $R2 $R2 - $6
  IntOp $R2 $R2 / 2
  IntOp $R2 $R2 + $R0 ; centerY
  ${If} $R1 < $7
    StrCpy $R1 $7
  ${EndIf}
  ${If} $R2 < $R0
    StrCpy $R2 $R0
  ${EndIf}
  System::Call 'user32::SetWindowPos(p $HWNDPARENT, p 0, i $R1, i $R2, i $5, i $6, i 0x0014)' ; SWP_NOZORDER|SWP_NOACTIVATE

  ; Set unified localized window title
  ${If} $LANGUAGE == ${SHIBA_LANG_SIMPCHINESE}
    SendMessage $HWNDPARENT ${WM_SETTEXT} 0 "STR:${SHIBA_ZH_WIN_TITLE}"
  ${Else}
    SendMessage $HWNDPARENT ${WM_SETTEXT} 0 "STR:${SHIBA_EN_WIN_TITLE}"
  ${EndIf}

  ; 4. Park legacy MUI header / branding / bevel controls off-screen permanently
  !insertmacro ShibaParkOuterCtrl 1034
  !insertmacro ShibaParkOuterCtrl 1046
  !insertmacro ShibaParkOuterCtrl 1035
  !insertmacro ShibaParkOuterCtrl 1028
  !insertmacro ShibaParkOuterCtrl 1256
  !insertmacro ShibaParkOuterCtrl 1045

  ; 5. Extract DPI-matched 24-bit Lanczos BMP (1:1 pixel match at 100/125/150/175/200% DPI)
  InitPluginsDir
  ${If} $ShibaWinW <= 680
    File "/oname=$PLUGINSDIR\shiba-hero.bmp" "${SHIBA_HERO_ASSET_DIR}\nsis-hero-100.bmp"
  ${ElseIf} $ShibaWinW <= 850
    File "/oname=$PLUGINSDIR\shiba-hero.bmp" "${SHIBA_HERO_ASSET_DIR}\nsis-hero-125.bmp"
  ${ElseIf} $ShibaWinW <= 1020
    File "/oname=$PLUGINSDIR\shiba-hero.bmp" "${SHIBA_HERO_ASSET_DIR}\nsis-hero-150.bmp"
  ${ElseIf} $ShibaWinW <= 1180
    File "/oname=$PLUGINSDIR\shiba-hero.bmp" "${SHIBA_HERO_ASSET_DIR}\nsis-hero-175.bmp"
  ${Else}
    File "/oname=$PLUGINSDIR\shiba-hero.bmp" "${SHIBA_HERO_ASSET_DIR}\nsis-hero-200.bmp"
  ${EndIf}

  ; Create persistent full-bleed top hero banner STATIC (WS_CHILD|WS_VISIBLE|SS_BITMAP = 0x5000000E)
  System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "", i 0x5000000E, i 0, i 0, i $ShibaWinW, i $ShibaHeroH, p $HWNDPARENT, p 19001, p 0, p 0) p .r0'
  StrCpy $ShibaHeroCtrl $0
  System::Call 'user32::LoadImageW(p 0, w "$PLUGINSDIR\shiba-hero.bmp", i 0, i $ShibaWinW, i $ShibaHeroH, i 0x0010) p .r1'
  StrCpy $ShibaHeroBmp $1
  ${If} $ShibaHeroCtrl != 0
  ${AndIf} $ShibaHeroBmp != 0
    SendMessage $ShibaHeroCtrl 0x0172 0 $ShibaHeroBmp ; STM_SETIMAGE, IMAGE_BITMAP
  ${EndIf}

  ; 6. Create white content backdrop (WS_CHILD|WS_CLIPSIBLINGS = 0x44000000, behind sibling controls)
  System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "", i 0x44000000, i 0, i $ShibaHeroH, i $ShibaWinW, i $ShibaContentH, p $HWNDPARENT, p 19002, p 0, p 0) p .r0'
  StrCpy $ShibaContentBg $0
  ${If} $ShibaContentBg != 0
    SetCtlColors $ShibaContentBg "" "FFFFFF"
    System::Call 'user32::SetWindowPos(p $ShibaContentBg, p 1, i 0, i $ShibaHeroH, i $ShibaWinW, i $ShibaContentH, i 0x0010)' ; HWND_BOTTOM
  ${EndIf}

  ; 7. Create persistent crisp footer divider (WS_CHILD|WS_VISIBLE|SS_ETCHEDHORZ = 0x50000010)
  IntOp $2 $ShibaHeroH + $ShibaContentH ; footerY
  System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "", i 0x50000010, i 0, i $2, i $ShibaWinW, i 2, p $HWNDPARENT, p 19003, p 0, p 0) p .r0'

  ; 8. Reposition MUI Header Title (1037) & Subtitle (1038) into content area top
  CreateFont $ShibaTitleFont "$(^Font)" "12" "700"
  IntOp $3 $ShibaHeroH + $ShibaPadTop ; titleY
  GetDlgItem $R0 $HWNDPARENT 1037
  ${If} $R0 != 0
    SendMessage $R0 ${WM_SETFONT} $ShibaTitleFont 0
    SetCtlColors $R0 "111111" "FFFFFF"
    System::Call 'user32::SetWindowPos(p $R0, p 0, i $ShibaPadX, i $3, i $ShibaInnerW, i $ShibaTitleH, i 0x0014)'
  ${EndIf}

  !insertmacro ShibaScale $4 4
  IntOp $3 $3 + $ShibaTitleH
  IntOp $3 $3 + $4 ; subY
  GetDlgItem $R0 $HWNDPARENT 1038
  ${If} $R0 != 0
    SetCtlColors $R0 "555555" "FFFFFF"
    System::Call 'user32::SetWindowPos(p $R0, p 0, i $ShibaPadX, i $3, i $ShibaInnerW, i $ShibaSubH, i 0x0014)'
  ${EndIf}

  ; 9. Reposition inner page host (1018) and full-window nsDialogs host (1044)
  !insertmacro ShibaScale $4 12
  IntOp $5 $3 + $ShibaSubH
  IntOp $5 $5 + $4 ; innerY
  IntOp $6 $2 - $5
  !insertmacro ShibaScale $4 10
  IntOp $6 $6 - $4 ; innerH
  GetDlgItem $R0 $HWNDPARENT 1018
  ${If} $R0 != 0
    System::Call 'user32::SetWindowPos(p $R0, p 0, i $ShibaPadX, i $5, i $ShibaInnerW, i $6, i 0x0014)'
  ${EndIf}

  GetDlgItem $R0 $HWNDPARENT 1044
  ${If} $R0 != 0
    System::Call 'user32::SetWindowPos(p $R0, p 0, i 0, i $ShibaHeroH, i $ShibaWinW, i $ShibaContentH, i 0x0014)'
  ${EndIf}

  ; 10. Reposition Back (3), Next (1), Cancel (2) into right-aligned 48px action footer
  !insertmacro ShibaScale $4 88 ; btnW
  !insertmacro ShibaScale $5 26 ; btnH
  !insertmacro ShibaScale $6 8  ; btnGap
  !insertmacro ShibaScale $7 16 ; marginR
  IntOp $R1 $ShibaBarH - $5
  IntOp $R1 $R1 / 2
  IntOp $R1 $2 + $R1 ; btnY

  ; Cancel (2)
  IntOp $R2 $ShibaWinW - $7
  IntOp $R2 $R2 - $4
  GetDlgItem $R0 $HWNDPARENT 2
  ${If} $R0 != 0
    System::Call 'user32::SetWindowPos(p $R0, p 0, i $R2, i $R1, i $4, i $5, i 0x0014)'
  ${EndIf}

  ; Next / Install / Finish (1)
  IntOp $R2 $R2 - $6
  IntOp $R2 $R2 - $4
  GetDlgItem $R0 $HWNDPARENT 1
  ${If} $R0 != 0
    System::Call 'user32::SetWindowPos(p $R0, p 0, i $R2, i $R1, i $4, i $5, i 0x0014)'
  ${EndIf}

  ; Back (3)
  IntOp $R2 $R2 - $6
  IntOp $R2 $R2 - $4
  GetDlgItem $R0 $HWNDPARENT 3
  ${If} $R0 != 0
    System::Call 'user32::SetWindowPos(p $R0, p 0, i $R2, i $R1, i $4, i $5, i 0x0014)'
  ${EndIf}

  Pop $R2
  Pop $R1
  Pop $R0
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; Welcome page: hide legacy left sidebar (1200) and lay out title/text full-width on pure white
Function ShibaHeroLayoutWelcome
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4

  FindWindow $0 "#32770" "" $HWNDPARENT
  ${If} $0 != 0
    GetDlgItem $1 $0 1200
    ${If} $1 != 0
      ShowWindow $1 ${SW_HIDE}
    ${EndIf}

    !insertmacro ShibaScale $2 32
    GetDlgItem $1 $0 1201
    ${If} $1 != 0
      SendMessage $1 ${WM_SETFONT} $ShibaTitleFont 0
      System::Call 'user32::SetWindowPos(p $1, p 0, i $ShibaPadX, i $ShibaPadTop, i $ShibaInnerW, i $2, i 0x0014)'
    ${EndIf}

    IntOp $3 $ShibaPadTop + $2
    !insertmacro ShibaScale $4 10
    IntOp $3 $3 + $4
    IntOp $4 $ShibaContentH - $3
    IntOp $4 $4 - $ShibaPadTop
    GetDlgItem $1 $0 1202
    ${If} $1 != 0
      System::Call 'user32::SetWindowPos(p $1, p 0, i $ShibaPadX, i $3, i $ShibaInnerW, i $4, i 0x0014)'
    ${EndIf}
  ${EndIf}

  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; When leaving Welcome into standard pages (Reinstall/Directory), match header label bg to dialog face
Function ShibaHeroLeaveWelcome
  Push $R0
  ${If} $ShibaContentBg != 0
    ShowWindow $ShibaContentBg ${SW_HIDE}
  ${EndIf}
  GetDlgItem $R0 $HWNDPARENT 1037
  ${If} $R0 != 0
    SetCtlColors $R0 "111111" ""
  ${EndIf}
  GetDlgItem $R0 $HWNDPARENT 1038
  ${If} $R0 != 0
    SetCtlColors $R0 "555555" ""
  ${EndIf}
  Pop $R0
FunctionEnd

; Installing progress page: pure white backdrop + unified bold heading + full-width progress bar
; Expects 1 stack arg: PassiveMode (0 or 1)
Function ShibaHeroLayoutInstFiles
  Exch $R9
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5

  ${If} $ShibaContentBg != 0
    ShowWindow $ShibaContentBg ${SW_SHOW}
  ${EndIf}

  GetDlgItem $0 $HWNDPARENT 1037
  ${If} $0 != 0
    SetCtlColors $0 "111111" "FFFFFF"
    ${If} $LANGUAGE == ${SHIBA_LANG_SIMPCHINESE}
      SendMessage $0 ${WM_SETTEXT} 0 "STR:${SHIBA_ZH_INSTALLING_TITLE}"
    ${Else}
      SendMessage $0 ${WM_SETTEXT} 0 "STR:${SHIBA_EN_INSTALLING_TITLE}"
    ${EndIf}
    ShowWindow $0 ${SW_SHOW}
  ${EndIf}

  GetDlgItem $0 $HWNDPARENT 1038
  ${If} $0 != 0
    SetCtlColors $0 "555555" "FFFFFF"
    ShowWindow $0 ${SW_HIDE}
  ${EndIf}

  FindWindow $0 "#32770" "" $HWNDPARENT
  ${If} $0 != 0
    SetCtlColors $0 "" "FFFFFF"
    !insertmacro ShibaScale $2 14
    IntOp $3 $ShibaHeroH + $ShibaPadTop
    IntOp $3 $3 + $ShibaTitleH
    IntOp $3 $3 + $2
    IntOp $4 $ShibaHeroH + $ShibaContentH
    IntOp $4 $4 - $3
    !insertmacro ShibaScale $2 12
    IntOp $4 $4 - $2
    System::Call 'user32::SetWindowPos(p $0, p 0, i $ShibaPadX, i $3, i $ShibaInnerW, i $4, i 0x0014)'

    !insertmacro ShibaScale $2 20
    GetDlgItem $1 $0 1006
    ${If} $1 != 0
      SetCtlColors $1 "444444" "FFFFFF"
      System::Call 'user32::SetWindowPos(p $1, p 0, i 0, i 0, i $ShibaInnerW, i $2, i 0x0014)'
    ${EndIf}

    !insertmacro ShibaScale $3 12
    IntOp $3 $2 + $3
    !insertmacro ShibaScale $5 22
    GetDlgItem $1 $0 1004
    ${If} $1 != 0
      System::Call 'user32::SetWindowPos(p $1, p 0, i 0, i $3, i $ShibaInnerW, i $5, i 0x0014)'
    ${EndIf}

    !insertmacro ShibaScale $2 12
    IntOp $3 $3 + $5
    IntOp $3 $3 + $2
    GetDlgItem $1 $0 1027
    ${If} $1 != 0
      ${If} $R9 = 1
        ShowWindow $1 ${SW_HIDE}
      ${Else}
        !insertmacro ShibaScale $2 96
        !insertmacro ShibaScale $5 24
        System::Call 'user32::SetWindowPos(p $1, p 0, i 0, i $3, i $2, i $5, i 0x0014)'
      ${EndIf}
    ${EndIf}

    IntOp $5 $4 - $3
    GetDlgItem $1 $0 1016
    ${If} $1 != 0
      ${If} $5 > 0
        System::Call 'user32::SetWindowPos(p $1, p 0, i 0, i $3, i $ShibaInnerW, i $5, i 0x0014)'
      ${EndIf}
    ${EndIf}
  ${EndIf}

  System::Call 'user32::InvalidateRect(p $HWNDPARENT, p 0, i 1)'

  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
  Pop $R9
FunctionEnd

!macro NSIS_HOOK_PREINSTALL
  Push $PassiveMode
  Call ShibaHeroLayoutInstFiles

  ${If} $UpdateMode = 1
  ${OrIf} $PassiveMode = 1
    IfFileExists "$INSTDIR\${MAINBINARYNAME}.exe" 0 shiba_preinstall_wait_done
    StrCpy $R9 0
    shiba_preinstall_wait_loop:
      System::Call 'kernel32::CreateFileW(w "$INSTDIR\${MAINBINARYNAME}.exe", i 0x40000000, i 0, p 0, i 3, i 0x80, p 0) p .r0'
      ${If} $0 != -1
      ${AndIf} $0 != 0
        System::Call 'kernel32::CloseHandle(p r0)'
        Goto shiba_preinstall_wait_done
      ${EndIf}
      IntOp $R9 $R9 + 1
      ${If} $R9 >= 24
        Goto shiba_preinstall_wait_done
      ${EndIf}
      Sleep 250
      Goto shiba_preinstall_wait_loop
    shiba_preinstall_wait_done:
  ${EndIf}
!macroend

!macro ShibaReplaceShortcut srcPath dstPath
  !insertmacro IsShortcutTarget "${srcPath}" "$INSTDIR\${MAINBINARYNAME}.exe"
  Pop $ShortcutTargetMatches
  ${If} $ShortcutTargetMatches <> 1
  ${AndIf} $OldMainBinaryName != ""
    !insertmacro IsShortcutTarget "${srcPath}" "$INSTDIR\$OldMainBinaryName"
    Pop $ShortcutTargetMatches
  ${EndIf}
  ${If} $ShortcutTargetMatches = 1
    SetOutPath $INSTDIR
    CreateShortcut "${dstPath}" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "${dstPath}"
    !insertmacro UnpinShortcut "${srcPath}"
    Delete "${srcPath}"
  ${EndIf}
!macroend

!macro ShibaRemoveShortcutIfMatches shortcutPath
  !insertmacro IsShortcutTarget "${shortcutPath}" "$INSTDIR\${MAINBINARYNAME}.exe"
  Pop $ShortcutTargetMatches
  ${If} $ShortcutTargetMatches <> 1
  ${AndIf} $OldMainBinaryName != ""
    !insertmacro IsShortcutTarget "${shortcutPath}" "$INSTDIR\$OldMainBinaryName"
    Pop $ShortcutTargetMatches
  ${EndIf}
  ${If} $ShortcutTargetMatches = 1
    !insertmacro UnpinShortcut "${shortcutPath}"
    Delete "${shortcutPath}"
  ${EndIf}
!macroend

!macro ShibaUninstallShortcutIfMatches shortcutPath
  !insertmacro IsShortcutTarget "${shortcutPath}" "$INSTDIR\${MAINBINARYNAME}.exe"
  Pop $ShortcutTargetMatches
  ${If} $ShortcutTargetMatches = 1
    !insertmacro UnpinShortcut "${shortcutPath}"
    Delete "${shortcutPath}"
  ${EndIf}
!macroend

!macro ShibaMigrateShortcutTarget shortcutPath
  ${If} $OldMainBinaryName != ""
  ${AndIf} $OldMainBinaryName != "${MAINBINARYNAME}.exe"
    !insertmacro IsShortcutTarget "${shortcutPath}" "$INSTDIR\$OldMainBinaryName"
    Pop $ShortcutTargetMatches
    ${If} $ShortcutTargetMatches = 1
      !insertmacro SetShortcutTarget "${shortcutPath}" "$INSTDIR\${MAINBINARYNAME}.exe"
      !insertmacro SetLnkAppUserModelId "${shortcutPath}"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREFINISHPAGE
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW ShibaHeroLayoutFinish

  Function ShibaHeroLayoutFinish
    Push $0
    Push $1
    Push $2
    Push $3
    Push $4

    ${If} $ShibaContentBg != 0
      ShowWindow $ShibaContentBg ${SW_HIDE}
    ${EndIf}

    FindWindow $0 "#32770" "" $HWNDPARENT
    ${If} $0 != 0
      GetDlgItem $1 $0 1200
      ${If} $1 != 0
        ShowWindow $1 ${SW_HIDE}
      ${EndIf}

      !insertmacro ShibaScale $2 30
      GetDlgItem $1 $0 1201
      ${If} $1 != 0
        SendMessage $1 ${WM_SETFONT} $ShibaTitleFont 0
        System::Call 'user32::SetWindowPos(p $1, p 0, i $ShibaPadX, i $ShibaPadTop, i $ShibaInnerW, i $2, i 0x0014)'
      ${EndIf}

      !insertmacro ShibaScale $4 8
      IntOp $3 $ShibaPadTop + $2
      IntOp $3 $3 + $4
      !insertmacro ShibaScale $2 44
      GetDlgItem $1 $0 1202
      ${If} $1 != 0
        System::Call 'user32::SetWindowPos(p $1, p 0, i $ShibaPadX, i $3, i $ShibaInnerW, i $2, i 0x0014)'
      ${EndIf}

      IntOp $3 $3 + $2
      !insertmacro ShibaScale $4 10
      IntOp $3 $3 + $4
      !insertmacro ShibaScale $2 22
      GetDlgItem $1 $0 1203
      ${If} $1 != 0
        System::Call 'user32::SetWindowPos(p $1, p 0, i $ShibaPadX, i $3, i $ShibaInnerW, i $2, i 0x0014)'
        IntOp $3 $3 + $2
        !insertmacro ShibaScale $4 6
        IntOp $3 $3 + $4
      ${EndIf}

      GetDlgItem $1 $0 1204
      ${If} $1 != 0
        System::Call 'user32::SetWindowPos(p $1, p 0, i $ShibaPadX, i $3, i $ShibaInnerW, i $2, i 0x0014)'
      ${EndIf}
    ${EndIf}

    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  !undef MUI_FINISHPAGE_SHOWREADME_FUNCTION
  !define MUI_FINISHPAGE_SHOWREADME_FUNCTION ShibaCreateOrUpdateDesktopShortcut

  Function ShibaCreateOrUpdateDesktopShortcut
    ${If} $LANGUAGE == ${SHIBA_LANG_SIMPCHINESE}
      !insertmacro ShibaRemoveShortcutIfMatches "$DESKTOP\${PRODUCTNAME}.lnk"
      ${If} $OldMainBinaryName != ""
        !insertmacro IsShortcutTarget "$DESKTOP\${SHIBA_ZH_SHORTCUT_NAME}.lnk" "$INSTDIR\$OldMainBinaryName"
        Pop $ShortcutTargetMatches
        ${If} $ShortcutTargetMatches = 1
          !insertmacro SetShortcutTarget "$DESKTOP\${SHIBA_ZH_SHORTCUT_NAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
          !insertmacro SetLnkAppUserModelId "$DESKTOP\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
          Return
        ${EndIf}
      ${EndIf}
      ${If} $WixUninstallKey == ""
        ${If} $UpdateMode = 1
        ${OrIf} $NoShortcutMode = 1
          Return
        ${EndIf}
      ${EndIf}
      SetOutPath $INSTDIR
      CreateShortcut "$DESKTOP\${SHIBA_ZH_SHORTCUT_NAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      !insertmacro SetLnkAppUserModelId "$DESKTOP\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
    ${Else}
      Call CreateOrUpdateDesktopShortcut
      !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      Pop $ShortcutTargetMatches
      ${If} $ShortcutTargetMatches = 1
        !insertmacro ShibaRemoveShortcutIfMatches "$DESKTOP\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
      ${EndIf}
    ${EndIf}
  FunctionEnd
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !ifdef LANG_SIMPCHINESE
    !if ${LANG_SIMPCHINESE} != ${SHIBA_LANG_SIMPCHINESE}
      !error "SHIBA_LANG_SIMPCHINESE does not match LANG_SIMPCHINESE"
    !endif
  !endif

  ${If} $LANGUAGE == ${SHIBA_LANG_SIMPCHINESE}
    ${If} $AppStartMenuFolder != ""
      !insertmacro ShibaMigrateShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
      !insertmacro ShibaReplaceShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$SMPROGRAMS\$AppStartMenuFolder\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
    ${EndIf}

    !insertmacro ShibaMigrateShortcutTarget "$SMPROGRAMS\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
    !insertmacro ShibaReplaceShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$SMPROGRAMS\${SHIBA_ZH_SHORTCUT_NAME}.lnk"

    !insertmacro ShibaMigrateShortcutTarget "$DESKTOP\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
    !insertmacro ShibaReplaceShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$DESKTOP\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
  ${Else}
    ${If} $AppStartMenuFolder != ""
      !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      Pop $ShortcutTargetMatches
      ${If} $ShortcutTargetMatches = 1
        !insertmacro ShibaRemoveShortcutIfMatches "$SMPROGRAMS\$AppStartMenuFolder\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
      ${EndIf}
    ${EndIf}

    !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $ShortcutTargetMatches
    ${If} $ShortcutTargetMatches = 1
      !insertmacro ShibaRemoveShortcutIfMatches "$SMPROGRAMS\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
    ${EndIf}

    !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $ShortcutTargetMatches
    ${If} $ShortcutTargetMatches = 1
      !insertmacro ShibaRemoveShortcutIfMatches "$DESKTOP\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    !insertmacro SetContext
    !if "${INSTALLMODE}" == "both"
      ${If} $MultiUser.InstallMode == "AllUsers"
        SetShellVarContext all
      ${Else}
        SetShellVarContext current
      ${EndIf}
    !endif

    ${If} $AppStartMenuFolder != ""
      !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${SHIBA_ZH_SHORTCUT_NAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      Pop $ShortcutTargetMatches
      ${If} $ShortcutTargetMatches = 1
        !insertmacro UnpinShortcut "$SMPROGRAMS\$AppStartMenuFolder\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
        Delete "$SMPROGRAMS\$AppStartMenuFolder\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
        RMDir "$SMPROGRAMS\$AppStartMenuFolder"
      ${EndIf}
    ${EndIf}

    !insertmacro ShibaUninstallShortcutIfMatches "$SMPROGRAMS\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
    !insertmacro ShibaUninstallShortcutIfMatches "$DESKTOP\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
  ${EndIf}
!macroend
