param([string]$Address='10.84.108.8',[string]$Stage='D:\MVBuild-287ff4\app')
$ErrorActionPreference='Stop'
if($Address -notmatch '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)' -or !(Get-NetIPAddress -IPAddress $Address -ErrorAction SilentlyContinue)){throw 'Specify the private IPv4 address of this PC'}
$dir=Join-Path $env:LOCALAPPDATA 'MatchVerseAdminTLS'
New-Item -ItemType Directory -Force -Path $dir |Out-Null
$private=Join-Path $dir 'local.p12'
$pass=Join-Path $dir 'pass'
$ip=Join-Path $dir 'ip'
$tool='C:\Program Files\Android\Android Studio\jbr\bin\keytool.exe'
if(!(Test-Path $private)){
 [IO.File]::WriteAllText($pass,[guid]::NewGuid().ToString('N')+[guid]::NewGuid().ToString('N'))
 [IO.File]::WriteAllText($ip,$Address)
 & $tool -genkeypair -alias matchverse -keyalg RSA -keysize 3072 -validity 90 -keystore $private -storetype PKCS12 -storepass:file $pass -dname "CN=$Address" -ext "SAN=ip:$Address" -ext 'EKU=serverAuth'
 if($LASTEXITCODE){throw 'Certificate creation failed'}
}
if([IO.File]::ReadAllText($ip) -ne $Address){throw 'IP changed. Restore the internal test address or rotate local certificate and rebuild.'}
$src=Join-Path $Stage 'android\app\src\main'
New-Item -ItemType Directory -Force -Path "$src\res\raw","$src\res\xml"|Out-Null
& $tool -exportcert -rfc -alias matchverse -keystore $private -storepass:file $pass -file "$src\res\raw\mvlocal.pem"
if($LASTEXITCODE){throw 'Certificate export failed'}
[IO.File]::WriteAllText("$src\res\xml\mv_security.xml",('<network-security-config><base-config cleartextTrafficPermitted="false"><trust-anchors><certificates src="system"/></trust-anchors></base-config><domain-config cleartextTrafficPermitted="false"><domain includeSubdomains="false">'+$Address+'</domain><trust-anchors><certificates src="@raw/mvlocal"/></trust-anchors></domain-config></network-security-config>'))
$m="$src\AndroidManifest.xml"
$v=[IO.File]::ReadAllText($m)
if(!$v.Contains('android:networkSecurityConfig')){[IO.File]::WriteAllText($m,$v.Replace('<application ','<application android:networkSecurityConfig="@xml/mv_security" '))}
Write-Output 'Only the internal stage now trusts the local certificate.'
