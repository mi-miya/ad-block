# Registers a monthly task that rebuilds the filter rules (1st of each month, 12:00).
$ErrorActionPreference = 'Stop'
$name = 'AdBlock Filter Update'
$node = (Get-Command node).Source
$build = Join-Path $PSScriptRoot 'build.mjs'

# Create with a plain monthly trigger, then set the real action and settings.
schtasks.exe /Create /F /TN $name /SC MONTHLY /D 1 /ST 12:00 /TR 'cmd.exe' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not create the task.' }

# conhost --headless keeps a console window from popping up.
$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless `"$node`" `"$build`""
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RunOnlyIfNetworkAvailable `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 30)
Set-ScheduledTask -TaskName $name -Action $action -Settings $settings | Out-Null
Get-ScheduledTaskInfo -TaskName $name | Select-Object TaskName, NextRunTime
