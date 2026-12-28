# Installs PiPilot IDE from its installer on this Windows machine as a new person would, starts it without a folder,
# has the Welcome page build something with the free model, and removes it. Saves pictures of the screen. For GitHub's
# runners: it takes the keyboard.
param([Parameter(Mandatory)][string]$Setup, [Parameter(Mandatory)][string]$Out)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type 'using System; using System.Runtime.InteropServices; public static class Win { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr w, int c); }'
[void][Win]::SetProcessDPIAware()
New-Item -ItemType Directory -Force $Out | Out-Null
$script:step = 0
function Save-Screen($name) {
	$script:step++
	$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
	$picture = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
	[System.Drawing.Graphics]::FromImage($picture).CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
	$picture.Save((Join-Path $Out ('{0:d2}-{1}.png' -f $script:step, $name)))
}
function Send-Keys($keys, $wait = 1) { [System.Windows.Forms.SendKeys]::SendWait($keys); Start-Sleep $wait }

# Where the installer puts it by itself, with a space as in many people's names. TEMP can be a short name (RUNNER~1), which no installation has.
$folder = Join-Path $env:LOCALAPPDATA 'Programs\PiPilot installed'
$run = Start-Process $Setup -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/CURRENTUSER', '/MERGETASKS=!runcode', "/DIR=`"$folder`"", "/LOG=`"$(Join-Path (Resolve-Path $Out) 'setup.log')`"" -PassThru -Wait
"Installer: exit $($run.ExitCode)"
if ($run.ExitCode) { throw 'The installer failed' }
$app = Join-Path $folder 'pipilot-ide.exe'
if (-not (Test-Path $app)) { Get-ChildItem $folder | Select-Object Name; throw 'The app is not where it was installed' }

& (Join-Path $folder 'bun.exe') (Join-Path $PSScriptRoot 'try-preview.js') (Join-Path $folder 'resources\app\extensions\pipilot\static.js')

$process = Start-Process $app -PassThru -RedirectStandardError (Join-Path $Out 'stderr.txt') -RedirectStandardOutput (Join-Path $Out 'stdout.txt')
for ($i = 0; $i -lt 60 -and -not $process.MainWindowHandle; $i++) { Start-Sleep 1; $process.Refresh() }
if (-not $process.MainWindowHandle) { Save-Screen 'no-window'; throw 'The IDE opened no window' }
[void][Win]::ShowWindow($process.MainWindowHandle, 3)
Start-Sleep 20
Save-Screen 'first-start'
Send-Keys '^+p' 2
Send-Keys 'PiPilot: Welcome' 2
Send-Keys '{ENTER}' 5
Save-Screen 'welcome'
Send-Keys 'One index.html that says Hello from Windows. Then open index.html in the preview.' 2
Send-Keys '{ENTER}' 2
Save-Screen 'signed-out'
# Past the picture, the model, Start building, the name, its place, the other folder and Sign in, to Use Kilo.
Send-Keys '{TAB 8}' 1
Save-Screen 'use-kilo'
Send-Keys '{ENTER}' 40
Save-Screen 'building'
# The chat asks before each step: Enter allows it.
foreach ($n in 1..4) { Send-Keys '{ENTER}' 12; Save-Screen "allowed-$n" }
$made = Join-Path $env:USERPROFILE 'PiPilot Projects'
"Projects:"; Get-ChildItem $made -Recurse -ErrorAction SilentlyContinue | ForEach-Object { "$($_.FullName) $($_.Length)" }
Get-Process pipilot-ide -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep 3
$gone = Start-Process (Join-Path $folder 'unins000.exe') -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART' -PassThru -Wait
"Uninstaller: exit $($gone.ExitCode)"
Start-Sleep 5
"The app is $(if (Test-Path $app) { 'still there' } else { 'removed' }), the projects are $(if (Test-Path $made) { 'still there' } else { 'not there' })"
