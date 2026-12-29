; 简聊 NSIS 安装脚本
!define APP_NAME "简聊"
!define APP_VERSION "2027.1.1"
!define APP_EXE "简聊.exe"
!define SRC_EXE "jianlian.exe"
!define APP_PUBLISHER "简聊"

Name "${APP_NAME} ${APP_VERSION}"
OutFile "简聊-安装包.exe"
InstallDir "$PROGRAMFILES64\${APP_NAME}"
InstallDirRegKey HKLM "Software\${APP_NAME}" "InstallDir"
RequestExecutionLevel admin
SetCompressor /SOLID lzma

; 界面
!include "MUI2.nsh"
!define MUI_ABORTWARNING
!define MUI_ICON "src-tauri\icons\icon.ico"
!define MUI_UNICON "src-tauri\icons\icon.ico"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

; 安装
Section "MainSection" SEC01
  SetOutPath "$INSTDIR"
  File "src-tauri\target\x86_64-pc-windows-gnu\release\${SRC_EXE}"
  ; exe 静态导入 WebView2Loader.dll，必须与 exe 同级分发。
  !if /FileExists "src-tauri\target\x86_64-pc-windows-gnu\release\WebView2Loader.dll"
    File "src-tauri\target\x86_64-pc-windows-gnu\release\WebView2Loader.dll"
  !endif
  ; 先清残留 .old，避免 Rename 因目标存在失败
  Delete /REBOOTOK "$INSTDIR\${APP_EXE}.old"
  IfFileExists "$INSTDIR\${APP_EXE}" 0 no_old_exe
    ClearErrors
    Rename "$INSTDIR\${APP_EXE}" "$INSTDIR\${APP_EXE}.old"
    IfErrors 0 no_old_exe
      MessageBox MB_OK|MB_ICONSTOP "无法替换 $INSTDIR\${APP_EXE}（文件被占用）。$\r$\n请先关闭正在运行的简聊后重新安装。" /SD IDOK
      Abort
  no_old_exe:
  ClearErrors
  Rename "$INSTDIR\${SRC_EXE}" "$INSTDIR\${APP_EXE}"
  IfErrors 0 rename_ok
    IfFileExists "$INSTDIR\${APP_EXE}.old" 0 +2
      Rename "$INSTDIR\${APP_EXE}.old" "$INSTDIR\${APP_EXE}"   ; 回滚
    MessageBox MB_OK|MB_ICONSTOP "安装失败：无法写入 $INSTDIR\${APP_EXE}。$\r$\n请检查目录权限或关闭占用程序。" /SD IDOK
    Abort
  rename_ok:
  Delete /REBOOTOK "$INSTDIR\${APP_EXE}.old"
  ; 写注册表
  WriteRegStr HKLM "Software\${APP_NAME}" "InstallDir" "$INSTDIR"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" "DisplayName" "${APP_NAME} ${APP_VERSION}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" "Publisher" "${APP_PUBLISHER}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" "DisplayVersion" "${APP_VERSION}"
  ; 卸载器
  WriteUninstaller "$INSTDIR\uninstall.exe"
  ; 开始菜单
  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\卸载.lnk" "$INSTDIR\uninstall.exe"
SectionEnd

; 卸载
Section "Uninstall"
  Delete "$INSTDIR\${APP_EXE}"
  Delete "$INSTDIR\${SRC_EXE}"
  Delete "$INSTDIR\${APP_EXE}.old"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\uninstall.exe"
  ; 用户数据默认保留，询问后才删除。
  ; 实际数据位置：%APPDATA%\jianlian（keys.json 等）、%LOCALAPPDATA%\com.jianlian.chat（WebView 存储/聊天记录），
  ; 以及安装目录下的 data（便携数据回退位置）。
  MessageBox MB_YESNO|MB_ICONQUESTION "是否同时删除简聊的用户设置与聊天记录？$\r$\n$\r$\n位置：$\r$\n%APPDATA%\jianlian$\r$\n%LOCALAPPDATA%\com.jianlian.chat$\r$\n$\r$\n选择「否」：仅卸载程序，保留设置和聊天记录。" /SD IDNO IDYES del_user_data
    Goto keep_user_data
  del_user_data:
    RMDir /r "$APPDATA\jianlian"
    RMDir /r "$LOCALAPPDATA\com.jianlian.chat"
    RMDir /r "$INSTDIR\data"
  keep_user_data:
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\卸载.lnk"
  RMDir "$SMPROGRAMS\${APP_NAME}"
  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}"
  DeleteRegKey HKLM "Software\${APP_NAME}"
SectionEnd
