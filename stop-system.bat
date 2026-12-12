@echo off
title Stop Stock System
color 0C

echo =========================================
echo      Stopping Stock Management System
echo =========================================
echo.
echo This will force close the background server...
echo.

:: สั่งปิดโปรเซส Node.js ทั้งหมดที่ทำงานอยู่
taskkill /F /IM node.exe

echo.
echo System stopped successfully.
pause
