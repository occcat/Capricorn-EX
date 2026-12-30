$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location (Join-Path $RepoRoot "host")

if (Test-Path "dist\cli.js") {
    if (-not (Test-Path "src")) {
        if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw "Install Node.js 22.19 or later first." }
        node ..\scripts\setup-host.mjs --prepare
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
    node dist\cli.js run @args
} else {
    npx.cmd tsx src\cli.ts run @args
}

exit $LASTEXITCODE
