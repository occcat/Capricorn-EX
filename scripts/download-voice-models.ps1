$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$TargetDir = Join-Path $RepoRoot "models\openvoice-v2"
New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null

$RegKey = Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings" -ErrorAction SilentlyContinue
if ($RegKey -and $RegKey.ProxyEnable -eq 1 -and $RegKey.ProxyServer) {
    $ProxyVal = $RegKey.ProxyServer
    if ($ProxyVal -notmatch "^https?://") { $ProxyVal = "http://$ProxyVal" }
    $env:HTTP_PROXY = $ProxyVal
    $env:HTTPS_PROXY = $ProxyVal
}

python -m pip install --quiet huggingface_hub
python -c "from huggingface_hub import snapshot_download; snapshot_download(repo_id='Hinotsuba/OpenVoice-ONNX-v2', local_dir=r'$TargetDir')"
Remove-Item -Recurse -Force (Join-Path $TargetDir ".cache") -ErrorAction SilentlyContinue
Write-Host "[Capricorn-EX] OpenVoice V2 ONNX models ready in $TargetDir"
