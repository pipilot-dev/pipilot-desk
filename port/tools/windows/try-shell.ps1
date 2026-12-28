# Runs commands on this Windows machine as PiPilot's agent does, started by a built IDE, and writes what came of each.
param([Parameter(Mandatory)][string]$App, [Parameter(Mandatory)][string]$Out)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force $Out | Out-Null
$out = (Resolve-Path $Out).Path
$env:SHELL_TRY_OUT = Join-Path $out 'shell.json'
foreach ($name in 'demo', 'my demo') {
	$project = New-Item -ItemType Directory -Force (Join-Path $env:TEMP $name)
	Set-Content (Join-Path $project 'package.json') '{ "name": "demo", "scripts": { "typecheck": "node -e \"console.log(42)\"", "test": "node -e \"console.log(43)\"" } }'
	$settings = New-Item -ItemType Directory -Force (Join-Path $env:TEMP "try-$($name.Length)\User")
	Set-Content (Join-Path $settings 'settings.json') '{ "security.workspace.trust.enabled": false }'
	$env:SHELL_TRY_OUT = Join-Path $out "$name.json"
	$process = Start-Process $App -ArgumentList '--user-data-dir', (Split-Path $settings), "--extensionDevelopmentPath=$PSScriptRoot\shell-try", "`"$($project.FullName)`"" -PassThru -RedirectStandardError (Join-Path $out "$name.txt")
	for ($i = 0; $i -lt 240; $i++) {
		Start-Sleep 1
		if ((Test-Path $env:SHELL_TRY_OUT) -and (Get-Content -Raw $env:SHELL_TRY_OUT) -match '"done": true') { break }
	}
	Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
	if (Test-Path $env:SHELL_TRY_OUT) { Get-Content -Raw $env:SHELL_TRY_OUT } else { "Nothing came for $name"; Get-Content (Join-Path $out "$name.txt") }
}
