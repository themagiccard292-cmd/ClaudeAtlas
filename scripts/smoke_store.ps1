# CI only (changes the machine: trusts a throw-away certificate). Signs and installs the Store package the way a buyer gets it, starts it
# on the data of a normal install, and records what programs started by the app can see and change outside the package.
$ErrorActionPreference = 'Stop'
$pkg = Resolve-Path 'release\DZA-Vector-Store.appx'
$old = "$env:APPDATA\Claude OS Agent"
$out = New-Item -ItemType Directory -Force 'store-report'
$problems = @()
function Check($name, $ok) { Write-Host ("{0}  {1}" -f $(if ($ok) { 'ok  ' } else { 'FAIL' }), $name); if (-not $ok) { $script:problems += $name } }

# --- sign with a test certificate (the Store puts its own on) and install
$cert = New-SelfSignedCertificate -Type Custom -Subject 'CN=DZA Vector Test' -KeyUsage DigitalSignature -CertStoreLocation 'Cert:\CurrentUser\My' -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
Export-Certificate -Cert $cert -FilePath "$env:TEMP\t.cer" | Out-Null
Import-Certificate -FilePath "$env:TEMP\t.cer" -CertStoreLocation 'Cert:\LocalMachine\TrustedPeople' | Out-Null
$kit = Get-ChildItem 'C:\Program Files (x86)\Windows Kits\10\bin\10.*\x64\signtool.exe' | Sort-Object FullName | Select-Object -Last 1
Copy-Item $pkg "$env:TEMP\signed.appx"
& $kit.FullName sign /fd SHA256 /sha1 $cert.Thumbprint "$env:TEMP\signed.appx"
if ($LASTEXITCODE) { throw 'signing failed' }

# --- a normal install's data, and a stand-in for Claude Code that notes what it can reach
New-Item -ItemType Directory -Force "$old\chats", "$env:APPDATA\npm" | Out-Null
$utf8 = New-Object Text.UTF8Encoding $false
[IO.File]::WriteAllText("$old\settings.json", '{"theme":"dark"}', $utf8)
[IO.File]::WriteAllText("$old\chats\upgradefixture.json", '{"id":"upgradefixture","title":"Upgrade fixture","provider":"claude","created":1,"updated":1,"session_id":null,"items":[{"id":"m","role":"user","text":"Keep this","ts":1}]}', $utf8)
Add-AppxPackage "$env:TEMP\signed.appx"
$app = Get-AppxPackage 'DZAdevs.DZAVector.Test'
$data = "$env:LOCALAPPDATA\Packages\$($app.PackageFamilyName)\LocalCache\Roaming\Claude OS Agent"
@"
@echo off
reg add HKCU\Software\DZAProbe /v fromChild /d yes /f >nul
echo x> "%APPDATA%\dza-probe.txt"
echo x> "%LOCALAPPDATA%\dza-probe.txt"
if exist "$data\settings.json" echo x> "%USERPROFILE%\dza-probe-reads-data.txt"
powershell -NoProfile -Command "New-ItemProperty -Force HKCU:\Software\DZAProbe2 -Name a -Value b" 2>nul
echo 2.1.0 (Claude Code)
"@ | Set-Content -Encoding ascii "$env:APPDATA\npm\claude.cmd"
New-Item -Force HKCU:\Software\DZAProbe2 | Out-Null

# --- start it like the Start menu does, plus a debugging port for the checks
Add-Type @'
using System; using System.Runtime.InteropServices;
[ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAam { int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string id, [MarshalAs(UnmanagedType.LPWStr)] string args, int opts, out uint pid); }
[ComImport, Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")] class Aam {}
public static class Starter { public static uint Go(string id, string args) { uint p; int hr = ((IAam)new Aam()).ActivateApplication(id, args, 0, out p); if (hr != 0) Marshal.ThrowExceptionForHR(hr); return p; } }
'@
Write-Host "started as process $([Starter]::Go("$($app.PackageFamilyName)!DZAVector", '--remote-debugging-port=9333'))"
node scripts/smoke_store.cjs 9333 $out
Check 'the app, its engine and its pages work' ($LASTEXITCODE -eq 0)

# --- where things landed, seen from outside the package
Check 'data lives in the package folder' (Test-Path "$data\settings.json")
Check 'chats of the normal version came along' (Test-Path "$data\chats\upgradefixture.json")
Check 'the engine writes its log there' (Test-Path "$data\logs\sidecar.log")
Check 'Claude Code was started and can read the app data' (Test-Path "$env:USERPROFILE\dza-probe-reads-data.txt")
Check 'a program the app starts can change real AppData (Roaming)' (Test-Path "$env:APPDATA\dza-probe.txt")
Check 'a program the app starts can change real AppData (Local)' (Test-Path "$env:LOCALAPPDATA\dza-probe.txt")
Check 'a program the app starts can change real Windows settings (registry)' ([bool](Get-ItemProperty HKCU:\Software\DZAProbe -ErrorAction SilentlyContinue))
Check 'PowerShell under it can too' ((Get-ItemProperty HKCU:\Software\DZAProbe2).a -eq 'b')
Get-ChildItem -Recurse "$env:LOCALAPPDATA\Packages\$($app.PackageFamilyName)" -Filter 'dza-probe*' | ForEach-Object FullName
Get-Content "$data\logs\sidecar.log" -Tail 40 -ErrorAction SilentlyContinue

# --- uninstalling must work cleanly
Get-Process | Where-Object { $_.Path -like "$($app.InstallLocation)*" } | Stop-Process -Force
Start-Sleep 2
Remove-AppxPackage $app.PackageFullName
Check 'uninstalls' (-not (Get-AppxPackage 'DZAdevs.DZAVector.Test'))
Check 'the data of the normal version is untouched' (Test-Path "$old\chats\upgradefixture.json")

# --- Microsoft's own checker, the same kind of test the Store runs first
$wack = 'C:\Program Files (x86)\Windows Kits\10\App Certification Kit\appcert.exe'
if (Test-Path $wack) {
  & $wack reset | Out-Null
  & $wack test -appxpackagepath "$env:TEMP\signed.appx" -reportoutputpath "$out\certification.xml" | Select-Object -Last 5
  if (Test-Path "$out\certification.xml") {
    [xml]$r = Get-Content "$out\certification.xml"
    Write-Host "certification kit: $($r.REPORT.OVERALL_RESULT)"
    foreach ($t in $r.SelectNodes('//TEST')) { if ($t.RESULT.InnerText -ne 'PASS') { Write-Host "$($t.RESULT.InnerText)  [optional: $($t.OPTIONAL)] $($t.NAME)"; $t.MESSAGES.MESSAGE | Select-Object -First 6 | ForEach-Object { Write-Host "      $($_.TEXT)" } } }
  }
} else { Write-Host 'certification kit: not on this machine' }

if ($problems) { throw "Failed: $($problems -join '; ')" }
