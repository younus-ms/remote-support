@echo off
title Build RemoteSupport.exe
cd /d "%~dp0..\client-win"
where dotnet >nul 2>nul
if errorlevel 1 (
  echo .NET SDK 8 is required: https://dotnet.microsoft.com/download
  pause
  exit /b 1
)
dotnet publish -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:EnableCompressionInSingleFile=true -o ..\dist\win-x64
echo.
echo Output: dist\win-x64\RemoteSupport.exe
pause
