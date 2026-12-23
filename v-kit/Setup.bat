@echo off
setlocal EnableExtensions
title MASK MAN - V - OpenCode depth engine

set "KIT_ROOT=%~dp0"
if "%KIT_ROOT:~-1%"=="\" set "KIT_ROOT=%KIT_ROOT:~0,-1%"

if not exist "%KIT_ROOT%\lib\menu.ps1" (
    echo.
    echo  ERROR: Run this from the extracted forge folder ^(lib\ missing^).
    echo.
    pause
    exit /b 1
)

if not exist "%KIT_ROOT%\forge\persona\AGENTS.md" (
    echo.
    echo  ERROR: forge\persona\AGENTS.md missing ^(V operating instruction^).
    echo.
    pause
    exit /b 1
)

chcp 65001 >nul 2>&1
mode con: cols=112 lines=42 >nul 2>&1

powershell -NoProfile -ExecutionPolicy Bypass -File "%KIT_ROOT%\lib\menu.ps1" -KitRoot "%KIT_ROOT%"
endlocal
exit /b 0
