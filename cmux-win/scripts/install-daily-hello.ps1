param([string]$UserData = (Join-Path $env:APPDATA 'DIANA'))
$ErrorActionPreference = 'Stop'
if ((Get-TimeZone).Id -ne 'SE Asia Standard Time') { throw 'Set this machine to Bangkok time before installing the 04:00 schedule.' }
$installDirectory = Join-Path $env:LOCALAPPDATA 'cmux Studio\daily-hello'
$nodeExe = (Get-Command node.exe -ErrorAction Stop).Source
$runner = Join-Path $installDirectory 'daily-hello.mjs'
$wrapper = Join-Path $installDirectory 'daily-hello.vbs'
[void](New-Item -ItemType Directory -Path $installDirectory -Force)
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'daily-hello.mjs') -Destination $runner -Force
$launch = @'
Option Explicit
Dim taskShell, taskCommand, taskExit
Set taskShell = CreateObject("WScript.Shell")
taskCommand = Chr(34) & "NODE_EXE" & Chr(34) & " " & Chr(34) & "RUNNER_PATH" & Chr(34) & " --user-data " & Chr(34) & "USER_DATA" & Chr(34)
If WScript.Arguments.Count > 0 Then
  If WScript.Arguments(0) = "--dry-run" Then taskCommand = taskCommand & " --dry-run"
End If
taskExit = taskShell.Run(taskCommand, 0, True)
WScript.Quit taskExit
'@
$launch = $launch.Replace('NODE_EXE', $nodeExe.Replace('"','""')).Replace('RUNNER_PATH', $runner.Replace('"','""')).Replace('USER_DATA', $UserData.Replace('"','""'))
Set-Content -LiteralPath $wrapper -Value $launch -Encoding Unicode
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$daily = New-ScheduledTaskTrigger -Daily -At '04:00'
$daily.StartBoundary = (Get-Date).Date.AddHours(4).AddDays([int]((Get-Date).Hour -ge 4)).ToString("yyyy-MM-dd'T'HH:mm:ss", [System.Globalization.CultureInfo]::InvariantCulture) + '+07:00'
$logon = New-ScheduledTaskTrigger -AtLogOn -User $identity.Name
$principal = New-ScheduledTaskPrincipal -UserId $identity.User.Value -LogonType Interactive -RunLevel Limited
$action = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\wscript.exe') -Argument ('//nologo "' + $wrapper + '"') -WorkingDirectory $installDirectory
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -WakeToRun -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 1)
Register-ScheduledTask -TaskName 'cmux Studio Daily Hello' -Action $action -Trigger @($daily, $logon) -Principal $principal -Settings $settings -Description 'Daily 04:00 Asia/Bangkok: say hello only to every cmux Studio account, including new profiles. Catch up after logon; once per profile per day.' -Force | Out-Null
Get-ScheduledTaskInfo -TaskName 'cmux Studio Daily Hello' | Select-Object TaskName,NextRunTime,LastTaskResult
