@echo off
rem Opens the technician console and the simulated client in the default browser.
start "" http://localhost:4100/tech
timeout /t 1 >nul
start "" http://localhost:4100/demo-client.html
