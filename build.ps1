# Builds "Claude Duo.exe" with the C# compiler included in Windows.
$ErrorActionPreference = 'Stop'
$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
& $csc /nologo /target:winexe /platform:x64 /optimize+ "/out:$PSScriptRoot\Claude Duo.exe" "/win32icon:$PSScriptRoot\design\claude-duo.ico" "/resource:$PSScriptRoot\mirror.mjs,mirror.mjs" /r:System.dll,System.Management.dll,System.Windows.Forms.dll "$PSScriptRoot\src\ClaudeDuo.cs"
if ($LASTEXITCODE) { throw "Build failed ($LASTEXITCODE)" }
"Built $PSScriptRoot\Claude Duo.exe"
