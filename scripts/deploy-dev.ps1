param(
    [string]$GameDir = $env:CAPRICORN_GAME_DIR
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot

if (-not $GameDir) {
    $Candidates = @(
        "D:\Games\SteamLibrary\steamapps\common\Cyberpunk 2077",
        "C:\Program Files (x86)\Steam\steamapps\common\Cyberpunk 2077",
        "D:\SteamLibrary\steamapps\common\Cyberpunk 2077",
        "C:\GOG Games\Cyberpunk 2077"
    )
    foreach ($Candidate in $Candidates) {
        if (Test-Path (Join-Path $Candidate "bin\x64")) {
            $GameDir = $Candidate
            break
        }
    }
}

if (-not $GameDir -or -not (Test-Path $GameDir)) {
    throw "未探测到《赛博朋克 2077》目录，请通过 -GameDir 或 CAPRICORN_GAME_DIR 指定。"
}

$TargetModDir = Join-Path $GameDir "bin\x64\plugins\cyber_engine_tweaks\mods\CapricornEX"
New-Item -ItemType Directory -Force -Path $TargetModDir | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $TargetModDir "modules") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $TargetModDir "assets") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $TargetModDir "data") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $TargetModDir "ipc") | Out-Null

Copy-Item -Force (Join-Path $RepoRoot "mod\init.lua") (Join-Path $TargetModDir "init.lua")
Copy-Item -Force (Join-Path $RepoRoot "mod\modules\*.lua") (Join-Path $TargetModDir "modules\")
Copy-Item -Force (Join-Path $RepoRoot "mod\assets\capri.png") (Join-Path $TargetModDir "assets\capri.png")

Write-Host "[Capricorn-EX] 已部署 CET 插件至: $TargetModDir" -ForegroundColor Cyan
