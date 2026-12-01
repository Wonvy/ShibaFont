@echo off
chcp 65001 >nul
cd /d D:\Code\ShibaFont
echo 正在启动 ShibaFont...
npm run tauri dev
pause
