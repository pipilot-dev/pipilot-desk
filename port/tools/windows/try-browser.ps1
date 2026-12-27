# Opens a built PiPilot IDE on this Windows machine, loads websites in its browser tab and saves pictures of the
# screen, with the list of its windows from the top one down. For GitHub's runners: it takes the keyboard.
param([Parameter(Mandatory)][string]$App, [Parameter(Mandatory)][string]$Out, [switch]$Raise)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class Win {
  public struct Rect { public int L, T, R, B; }
  delegate bool Each(IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, Each e, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr w, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w, out Rect r);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
  [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr w);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr w);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr w, int c);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr w, IntPtr a, int x, int y, int cx, int cy, uint f);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint f, int x, int y, uint d, IntPtr e);
  public static void Click(int x, int y) { SetCursorPos(x, y); System.Threading.Thread.Sleep(500); mouse_event(2, 0, 0, 0, IntPtr.Zero); mouse_event(4, 0, 0, 0, IntPtr.Zero); }
  public static string Name(IntPtr w) { var s = new StringBuilder(256); GetClassNameW(w, s, 256); return s.ToString(); }
  public static List<IntPtr> Children(IntPtr p) { var all = new List<IntPtr>(); EnumChildWindows(p, (w, l) => { all.Add(w); return true; }, IntPtr.Zero); return all; }
  public static string About(IntPtr w) { Rect r; GetWindowRect(w, out r); return string.Format("{0:x} in {1:x} {2} {3},{4} {5}x{6} {7}", (long)w, (long)GetParent(w), Name(w), r.L, r.T, r.R - r.L, r.B - r.T, IsWindowVisible(w) ? "shown" : "hidden"); }
}
'@
[void][Win]::SetProcessDPIAware()
New-Item -ItemType Directory -Force $Out | Out-Null
$project = New-Item -ItemType Directory -Force (Join-Path $env:TEMP 'demo')
Set-Content (Join-Path $project 'README.md') '# Demo'
$settings = New-Item -ItemType Directory -Force (Join-Path $env:TEMP 'pipilot-try\User')
Set-Content (Join-Path $settings 'settings.json') '{ "security.workspace.trust.enabled": false }'

$script:step = 0
function Save-Screen($name) {
	$script:step++
	$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
	$picture = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
	$graphics = [System.Drawing.Graphics]::FromImage($picture)
	$graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
	$picture.Save((Join-Path $Out ('{0:d2}-{1}.png' -f $script:step, $name)))
}
function Send-Keys($keys, $wait = 2) {
	[void][Win]::SetForegroundWindow($window)
	[System.Windows.Forms.SendKeys]::SendWait($keys)
	Start-Sleep $wait
}
function Write-Windows($name) {
	"== $name"
	[Win]::Children($window) | ForEach-Object { [Win]::About($_) }
}

$process = Start-Process $App -ArgumentList '--user-data-dir', (Split-Path $settings), $project.FullName -PassThru -RedirectStandardError (Join-Path $Out 'stderr.txt') -RedirectStandardOutput (Join-Path $Out 'stdout.txt')
for ($i = 0; $i -lt 60 -and -not $process.MainWindowHandle; $i++) { Start-Sleep 1; $process.Refresh() }
$window = $process.MainWindowHandle
if (-not $window) { Save-Screen 'no-window'; throw 'The IDE opened no window' }
[void][Win]::ShowWindow($window, 3)
Start-Sleep 20
# The process has more top windows than the one people see.
$window = [Win]::GetForegroundWindow()
Save-Screen 'opened'
Send-Keys '^%b' 10
Save-Screen 'browser'
$log = @(Write-Windows 'browser')
foreach ($site in 'https://example.com', 'https://www.google.com') {
	Send-Keys '^l'
	Send-Keys $site 1
	Send-Keys '{ENTER}' 12
	$name = ([uri]$site).Host
	Save-Screen $name
	$log += Write-Windows $name
}
# A file to save, which the bar under the page offers to the chat; then the AI chat, with its bar.
Send-Keys '^l'
Send-Keys 'https://codeload.github.com/octocat/Hello-World/zip/refs/heads/master' 1
Send-Keys '{ENTER}' 8
Save-Screen 'download'
Send-Keys '^%i' 15
Save-Screen 'free-ai'
# The microphone in the chat: this machine has none, so the chat says what is missing.
$area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
[Win]::Click($area.Right - 92, $area.Bottom - 97)
Start-Sleep 6
Save-Screen 'speak'
# The button that gives the chat the whole window, second from the right in its title.
$right = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea.Right
foreach ($name in 'maximized', 'restored') {
	[Win]::Click($right - 46, 52)
	Start-Sleep 4
	Save-Screen "chat-$name"
	$log += Write-Windows "chat-$name"
}
$log | Tee-Object (Join-Path $Out 'windows.txt')
if ($Raise) {
	# The windows in the IDE's own, the lowest first: which one hides the page?
	$hosts = @([Win]::Children($window) | Where-Object { [Win]::Name($_) -eq 'RSCodeWebviewHost' })
	[void][Win]::SetWindowPos($hosts[-1], [IntPtr]::Zero, 0, 0, 0, 0, 0x13)
	Start-Sleep 3
	Save-Screen 'raised'
	Write-Windows 'raised' | Tee-Object (Join-Path $Out 'windows.txt') -Append
}
Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
