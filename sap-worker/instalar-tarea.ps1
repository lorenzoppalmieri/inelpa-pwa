# Deja el worker de SAP corriendo siempre en esta PC (Programador de tareas).
# Correr en PowerShell COMO ADMINISTRADOR:
#   powershell -ExecutionPolicy Bypass -File .\instalar-tarea.ps1
# Arranca con Windows y, si se corta por lo que sea, revive en 5 minutos o menos.
# Se puede correr de nuevo para actualizar. (Texto sin acentos a proposito.)
$ErrorActionPreference = 'Stop'
$nombre = 'INELPA SAP Worker'
$dir = $PSScriptRoot

$yo = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $yo.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host 'Falta abrir PowerShell como administrador.' -ForegroundColor Red; exit 1
}
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { Write-Host 'No se encontro Node.js. Instalarlo desde nodejs.org.' -ForegroundColor Red; exit 1 }
if (-not (Test-Path (Join-Path $dir 'config.json'))) { Write-Host 'Falta config.json en esta carpeta.' -ForegroundColor Red; exit 1 }

# Cerrar cualquier worker anterior (ventana o tarea).
Stop-ScheduledTask -TaskName $nombre -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like '*worker.mjs*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 2
Remove-Item (Join-Path $dir 'worker.lock') -Force -ErrorAction SilentlyContinue

$accion = New-ScheduledTaskAction -Execute $node -Argument 'worker.mjs' -WorkingDirectory $dir
$alIniciar = New-ScheduledTaskTrigger -AtStartup
$cada5 = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5)
$conf = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $nombre -Action $accion -Trigger $alIniciar, $cada5 -Settings $conf `
  -User 'SYSTEM' -RunLevel Highest -Force | Out-Null
Start-ScheduledTask -TaskName $nombre
Start-Sleep -Seconds 15

$estado = (Get-ScheduledTask -TaskName $nombre).State
if ($estado -eq 'Running') { Write-Host "Listo: el worker quedo corriendo ($nombre)." -ForegroundColor Green }
else { Write-Host "La tarea quedo en estado: $estado. Mirar el registro de abajo." -ForegroundColor Red }
$log = Get-ChildItem (Join-Path $dir 'logs') -Filter 'worker-*.log' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | Select-Object -Last 1
if ($log) { Get-Content $log.FullName -Tail 30 -Encoding UTF8 }
