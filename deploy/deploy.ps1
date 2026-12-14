# Deploy this app to the Raspberry Pi ("spi"):
#   1. npm run build (web/dist)
#   2. copy server/, web/dist/, app.config.json to /opt/<name> (data/ on the Pi is never touched)
#   3. -Install: also install the systemd unit (first deployment)
#   4. restart the service and show its status
# The Pi is a running server: Claude asks Emil in chat before running this script.
#
#   .\deploy\deploy.ps1                 # update code + restart
#   .\deploy\deploy.ps1 -Install        # first time: unit file + enable
#   .\deploy\deploy.ps1 -NoRestart      # copy only
#   .\deploy\deploy.ps1 -Logs           # only show the last log lines of the service
# After the restart it checks api/state (or app.config.json "healthPath") on the Pi and fails loudly if the app does not answer.
param(
    [switch]$Install,
    [switch]$NoRestart,
    [switch]$Logs,
    [string]$PiHost = "emil@192.168.178.69"
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$cfg = Get-Content (Join-Path $root "app.config.json") -Raw | ConvertFrom-Json
$name = $cfg.name
$ssh = "C:\Windows\System32\OpenSSH\ssh.exe"
$scp = "C:\Windows\System32\OpenSSH\scp.exe"
$remote = "/opt/$name"

if ($Logs) {
    & $ssh -o BatchMode=yes $PiHost "journalctl -u $name --no-pager -n 60"
    exit 0
}

Write-Host "== build web/dist"
Push-Location (Join-Path $root "web")
npm run build
if ($LASTEXITCODE -ne 0) { Pop-Location; throw "build failed" }
Pop-Location

Write-Host "== copy to ${PiHost}:$remote"
& $ssh -o BatchMode=yes $PiHost "sudo mkdir -p $remote/web $remote/data && sudo chown -R `$USER $remote && rm -rf $remote/web/dist $remote/server"
& $scp -o BatchMode=yes -r (Join-Path $root "server") "${PiHost}:$remote/"
& $scp -o BatchMode=yes -r (Join-Path $root "web\dist") "${PiHost}:$remote/web/"
& $scp -o BatchMode=yes (Join-Path $root "app.config.json") "${PiHost}:$remote/"

if ($Install) {
    Write-Host "== install systemd unit $name.service"
    $unit = (Get-Content (Join-Path $PSScriptRoot "app.service") -Raw) `
        -replace "APP_NAME", $name -replace "APP_TITLE", $cfg.title -replace "APP_PORT", $cfg.port `
        -replace " ?APP_ARGS", $(if ($cfg.serverArgs) { " " + $cfg.serverArgs } else { "" })
    $tmp = Join-Path $env:TEMP "$name.service"
    [IO.File]::WriteAllText($tmp, ($unit -replace "`r`n", "`n"))
    & $scp -o BatchMode=yes $tmp "${PiHost}:/tmp/$name.service"
    & $ssh -o BatchMode=yes $PiHost "sudo mv /tmp/$name.service /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable $name"
    Write-Host "Public via Tailscale Funnel (run once on the Pi, after asking):"
    Write-Host "  sudo tailscale funnel --bg --set-path /$name http://127.0.0.1:$($cfg.port)"
}

if (-not $NoRestart) {
    Write-Host "== restart $name"
    & $ssh -o BatchMode=yes $PiHost "sudo systemctl restart $name && sleep 3 && systemctl --no-pager --lines=15 status $name"
    Write-Host "== health check"
    $health = if ($cfg.healthPath) { $cfg.healthPath.TrimStart("/") } else { "api/state" }   # app.config.json "healthPath"
    & $ssh -o BatchMode=yes $PiHost "for i in 1 2 3 4 5; do curl -fsS -o /dev/null http://127.0.0.1:$($cfg.port)/$health && echo '$health OK' && exit 0; sleep 2; done; echo '$health does not answer'; journalctl -u $name --no-pager -n 30; exit 1"
    if ($LASTEXITCODE -ne 0) { throw "health check failed" }
    Write-Host "Public: https://spi.tail1bef37.ts.net/$name/  (if the Funnel path is set up)"
}
