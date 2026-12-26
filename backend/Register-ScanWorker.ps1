$ErrorActionPreference = 'Stop'
$base = $PSScriptRoot
$node = (Get-Command node.exe).Source
$account = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$name = 'MatchVerse Windows Scan Worker'
$arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -Command "& ''{0}'' --env-file=.env --import tsx src/localScanWorker.ts >> worker-0043-task.log 2>&1; exit $LASTEXITCODE"' -f $node
$action = New-ScheduledTaskAction -Execute (Join-Path $PSHOME 'powershell.exe') -Argument $arguments -WorkingDirectory $base
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $account
$principal = New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 10 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskName $name
