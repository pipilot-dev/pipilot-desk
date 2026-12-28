# Checks on this Windows machine that PiPilot IDE goes on without a window: it closes the last one while the always-on
# agent has a routine, starts that routine with a new file, uses the icon in the tray, starts PiPilot again and starts it
# hidden. Saves pictures of the screen. For GitHub's runners: it takes the keyboard and the mouse.
param([Parameter(Mandatory)][string]$App, [Parameter(Mandatory)][string]$Out)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class Win {
  delegate bool Each(IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out uint p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextLengthW(IntPtr w);
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr w, uint m, IntPtr a, IntPtr b);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint f, int x, int y, uint d, IntPtr e);
  public static void RightClick(int x, int y) { SetCursorPos(x, y); System.Threading.Thread.Sleep(600); mouse_event(8, 0, 0, 0, IntPtr.Zero); mouse_event(16, 0, 0, 0, IntPtr.Zero); }
  /// The titled window of a process that a person can see.
  public static IntPtr Shown(uint process) { IntPtr found = IntPtr.Zero; EnumWindows((w, l) => { uint p; GetWindowThreadProcessId(w, out p); if (p == process && IsWindowVisible(w) && GetWindowTextLengthW(w) > 0) { found = w; return false; } return true; }, IntPtr.Zero); return found; }
}
'@
[void][Win]::SetProcessDPIAware()
New-Item -ItemType Directory -Force $Out | Out-Null
$script:step = 0; $script:wrong = @()
function Save-Screen($name) {
	$script:step++
	$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
	$picture = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
	[System.Drawing.Graphics]::FromImage($picture).CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
	$picture.Save((Join-Path $Out ('{0:d2}-{1}.png' -f $script:step, $name)))
}
function Wait-For($seconds, $check) { for ($i = 0; $i -lt $seconds * 2; $i++) { if (& $check) { return $true }; Start-Sleep -Milliseconds 500 }; $false }
function Confirm-That($what, $holds) { "$(if ($holds) { 'ok   ' } else { 'WRONG' }) $what"; if (-not $holds) { $script:wrong += $what }; Save-Screen ($what -replace '[^a-zA-Z]+', '-') }
function Test-Shown { [Win]::Shown($script:process.Id) -ne [IntPtr]::Zero }

$data = Join-Path $env:TEMP 'pipilot-tray'
$watched = (New-Item -ItemType Directory -Force (Join-Path $env:TEMP 'watched')).FullName
$store = New-Item -ItemType Directory -Force (Join-Path $data 'User\globalStorage\pipilot.pipilot\always')
$state = Join-Path $store 'state.json'
$routine = @{ id = 'try'; on = $true; createdAt = 1; name = 'Tidy the folder'; task = 'Say what is new.'; when = @{ kind = 'folder'; path = $watched }; free = $false; apps = @() }
[IO.File]::WriteAllText($state, (@{ paused = $false; routines = @($routine); runs = @() } | ConvertTo-Json -Depth 6))
function Start-App($more) { Start-Process $App -ArgumentList (@("--user-data-dir=`"$data`"") + $more) -PassThru -RedirectStandardError (Join-Path $Out "stderr-$($script:step).txt") }
function Get-Runs { try { @((Get-Content $state -Raw | ConvertFrom-Json).runs).Count } catch { 0 } }

$script:process = Start-App @()
Confirm-That 'it opens a window' (Wait-For 60 { Test-Shown })
# Until the agent has looked at the folder once.
$seen = Join-Path $store 'seen-try.json'
$looked = Wait-For 90 { Test-Path $seen }
if (-not $looked) { Get-ChildItem $store | Select-Object Name; }
Confirm-That 'the agent watches the folder' $looked
Start-Sleep 5
# As the close button does.
[void][Win]::PostMessageW([Win]::Shown($process.Id), 0x10, [IntPtr]::Zero, [IntPtr]::Zero)
Confirm-That 'closing hides the window' (Wait-For 15 { -not (Test-Shown) })
Start-Sleep 5
$process.Refresh()
Confirm-That 'it goes on' (-not $process.HasExited)
Set-Content (Join-Path $watched 'new.txt') 'x'
Confirm-That 'a new file starts the routine' (Wait-For 70 { (Get-Runs) -gt 0 })
Start-Sleep 8
Save-Screen 'after-the-run'

function Find-Icon {
	$name = New-Object System.Windows.Automation.PropertyCondition ([System.Windows.Automation.AutomationElement]::ClassNameProperty), 'SystemTray.NormalButton'
	foreach ($element in [System.Windows.Automation.AutomationElement]::RootElement.FindAll('Descendants', $name)) { if ($element.Current.Name -like 'PiPilot*') { return $element } }
}
function Open-Menu {
	$icon = Find-Icon
	if (-not $icon) {
		# Behind the arrow, where Windows puts a new icon.
		$all = [System.Windows.Automation.AutomationElement]::RootElement.FindAll('Descendants', (New-Object System.Windows.Automation.PropertyCondition ([System.Windows.Automation.AutomationElement]::ClassNameProperty), 'SystemTray.NormalButton'))
		"Tray: $(($all | ForEach-Object { $_.Current.Name }) -join ' | ')"
		$arrow = $all | Where-Object { $_.Current.Name -like '*idden icons*' } | Select-Object -First 1
		if ($arrow) { $arrow.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); Start-Sleep 2; $icon = Find-Icon }
	}
	Save-Screen 'tray'
	if (-not $icon) { return $false }
	Write-Host "Icon: $($icon.Current.Name)"
	$at = $icon.Current.BoundingRectangle
	[Win]::RightClick([int]($at.X + $at.Width / 2), [int]($at.Y + $at.Height / 2)); Start-Sleep 2
	Save-Screen 'menu'
	$true
}
$menu = Open-Menu
$menu | Where-Object { $_ -isnot [bool] }
Confirm-That 'the icon is in the tray' ($menu -contains $true)
if ($menu -contains $true) { [System.Windows.Forms.SendKeys]::SendWait('o'); Confirm-That 'Open in its menu shows the window' (Wait-For 10 { Test-Shown }) }
if (Test-Shown) { [void][Win]::PostMessageW([Win]::Shown($process.Id), 0x10, [IntPtr]::Zero, [IntPtr]::Zero); [void](Wait-For 15 { -not (Test-Shown) }) }
[void](Start-App @())
Confirm-That 'starting it again shows the window' (Wait-For 20 { Test-Shown })
[void][Win]::PostMessageW([Win]::Shown($process.Id), 0x10, [IntPtr]::Zero, [IntPtr]::Zero); [void](Wait-For 15 { -not (Test-Shown) })
$menu = Open-Menu
if ($menu -contains $true) { [System.Windows.Forms.SendKeys]::SendWait('q'); Confirm-That 'Quit in its menu ends it' (Wait-For 20 { $process.HasExited }) }
if (-not $process.HasExited) { $process.Kill() }
Start-Sleep 4
$before = Get-Runs
$script:process = Start-App @('--background')
$appeared = Wait-For 25 { Test-Shown }
Confirm-That 'started with the computer it shows no window' (-not $appeared -and -not $process.HasExited)
Set-Content (Join-Path $watched 'second.txt') 'x'
Confirm-That 'and does its routine' (Wait-For 70 { (Get-Runs) -gt $before })
[void](Start-App @())
Confirm-That 'and opens when it is started' (Wait-For 20 { Test-Shown })
Get-Content $state
if (-not $process.HasExited) { $process.Kill() }
if ($wrong) { throw "Wrong: $($wrong -join '; ')" }
