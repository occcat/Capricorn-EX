$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location (Join-Path $RepoRoot "host")

if (Test-Path "dist\cli.js") {
    node dist\cli.js run @args
} else {
    npx.cmd tsx src\cli.ts run @args
}
