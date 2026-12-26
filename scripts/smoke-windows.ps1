# Used by .github/workflows/windows-installer.yml, on a machine that is thrown
# away: it installs and uninstalls RackTemp. Don't run it on your own PC.
#
#   smoke-windows.ps1 install <setup.exe>   install and wait for the app
#   smoke-windows.ps1 upgrade <setup.exe>   upgrade an install already set up by
#                                           smoke-test.mjs, then restart,
#                                           uninstall keeping the data, reinstall
param(
    [Parameter(Mandatory)][ValidateSet("install", "upgrade")][string]$Mode,
    [Parameter(Mandatory)][string]$Setup
)

$ErrorActionPreference = "Stop"
$url = "https://127.0.0.1:7431"
$app = "$env:ProgramFiles\RackTemp"
$data = "$env:ProgramData\RackTemp"
$logs = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { $env:TEMP }

function Assert([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw "FAIL $Message" }
    Write-Host "ok   $Message"
}

function Invoke-Setup([string]$Exe, [string]$Name) {
    $log = Join-Path $logs "racktemp-$Name.log"
    $process = Start-Process $Exe "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LOG=`"$log`"" -PassThru -Wait
    Assert ($process.ExitCode -eq 0) "$Name exits with 0"
    return $log
}

function Wait-App {
    for ($i = 0; $i -lt 60; $i++) {
        try {
            Invoke-WebRequest "$url/api/version" -SkipCertificateCheck -TimeoutSec 5 | Out-Null
            return
        } catch { Start-Sleep -Seconds 1 }
    }
    throw "FAIL the app does not answer"
}

function Test-App([string]$Name) {
    Wait-App
    node "$PSScriptRoot/smoke-test.mjs" check $url
    Assert ($LASTEXITCODE -eq 0) "$Name keeps login and data"
}

function Test-Install([string]$Log) {
    $failures = Select-String -Path $Log -Pattern "\.exe failed \(exit code"
    if ($failures) { $failures | ForEach-Object { Write-Host $_.Line } }
    Assert (-not $failures) "no setup command failed"
    $service = Get-CimInstance Win32_Service -Filter "Name='RackTemp'"
    Assert ($service.PathName -eq "`"$app\service\RackTempService.exe`"") "the service runs $($service.PathName)"
    Assert ($service.StartMode -eq "Auto" -and $service.StartName -eq "LocalSystem") "the service starts with Windows"
    Assert (-not (Test-Path "$app\nssm.exe")) "nssm is gone"
    $users = (Get-Acl $data).Access | Where-Object { $_.IdentityReference -notmatch "SYSTEM|Administrators" }
    Assert (-not $users) "the data folder is closed to normal users"
}

if ($Mode -eq "install") {
    Invoke-Setup $Setup "install-previous" | Out-Null
    Wait-App
    exit 0
}

$log = Invoke-Setup $Setup "upgrade"
Test-Install $log
Test-App "the upgrade"

Stop-Service RackTemp
Assert (-not (Get-Process node -ErrorAction SilentlyContinue | Where-Object Path -Like "$app\*")) "stopping the service stops the app"
Assert ([bool](Select-String -Path "$data\service.log" -Pattern "\[shutdown\] end of input" -Quiet)) "the app was asked to stop"
Assert (-not (Select-String -Path "$data\service.log" -Pattern "did not stop in time" -Quiet)) "the app stopped in time"
Start-Service RackTemp
Test-App "a restart"

# The app ending by itself (it does after a restore) must bring it back.
Get-Process node | Where-Object Path -Like "$app\*" | Stop-Process -Force
Start-Sleep -Seconds 1
Test-App "a crash"

# Silent: keeps the data.
Invoke-Setup "$app\unins000.exe" "uninstall" | Out-Null
Assert (-not (Get-Service RackTemp -ErrorAction SilentlyContinue)) "the service is gone"
Assert (-not (Test-Path $app)) "the program folder is gone"
Assert (Test-Path "$data\data\db.sqlite") "the data is still there"

$log = Invoke-Setup $Setup "reinstall"
Test-Install $log
Test-App "a reinstall"
