$ErrorActionPreference='Stop'
$env:CORS_ORIGINS='http://127.0.0.1:5173,http://localhost:5173'
$env:MV_LOCAL_SCAN_WORKER='true'
$env:VITE_API_BASE_URL='http://127.0.0.1:5000'
function Start-MatchVerseService([int]$port,[string]$root,[string[]]$arguments){
 if(!(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue)){
 Start-Process -WindowStyle Hidden -FilePath node.exe -ArgumentList $arguments -WorkingDirectory (Join-Path $PSScriptRoot $root)
 }
}
Start-MatchVerseService 5000 backend @('tests/local32.mjs')
Start-MatchVerseService 5173 admin @('node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','5173','--strictPort')
Start-Sleep -Seconds 4
foreach($url in 'http://127.0.0.1:5000/health','http://127.0.0.1:5173'){
 if((Invoke-WebRequest -UseBasicParsing -Uri $url).StatusCode -ne 200){throw 'Check local services'}
}
Write-Output 'Desktop dashboard http://127.0.0.1:5173'
Start-MatchVerseService 5443 backend @('tests/admin-lan.mjs')
Write-Output 'Native admin requires the same trusted Wi-Fi and the pinned internal APK.'
