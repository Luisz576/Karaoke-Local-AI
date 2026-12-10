@echo off
chcp 65001 >nul
cd /d "%~dp0"

set VENV=.venv
set PYTHON=%VENV%\Scripts\python.exe

echo ===================================================
echo   Karaoke Platform - iniciando...
echo ===================================================

REM Criar o venv se nao existir
if not exist "%VENV%\Scripts\python.exe" (
    echo [1/3] Criando ambiente virtual...
    python -m venv %VENV%
    if errorlevel 1 (
        echo ERRO: nao foi possivel criar o venv. Verifique se o Python esta instalado e no PATH.
        pause
        exit /b 1
    )
) else (
    echo [1/3] Ambiente virtual ja existe.
)

REM Instalar dependencias (sempre, para garantir que estao atualizadas)
echo [2/3] Instalando dependencias (pode demorar na primeira vez)...
"%PYTHON%" -m pip install --upgrade pip >nul
"%PYTHON%" -m pip install -r requirements.txt
if errorlevel 1 (
    echo ERRO: falha ao instalar dependencias.
    pause
    exit /b 1
)

echo [3/3] Iniciando o app...
echo Karaoke Platform: http://127.0.0.1:8000
echo (feche esta janela ou pressione Ctrl+C para encerrar)
echo.
"%PYTHON%" app.py

pause
