# The Gateway icon in the Windows notification area: open the dashboard, start and stop the server, start at sign-in.
# Run it with "gateway-ai tray", or from a source folder with "node bin/gateway-ai.mjs tray".
param(
  [Parameter(Mandatory)] [string]$Node,
  [Parameter(Mandatory)] [string]$Script,   # what starts the server: start.mjs in a source folder, else gateway-ai.mjs
  [Parameter(Mandatory)] [string]$Data,     # the server's data folder; a file named "stop" there asks it to close
  [int]$Port = 3000,
  [ValidateSet('tray', 'start', 'stop', 'status')] [string]$Do = 'tray'
)
$ErrorActionPreference = 'Stop'
$url = "http://localhost:$Port"

function Test-Gateway {
  try { return (Invoke-RestMethod "http://127.0.0.1:$Port/health" -TimeoutSec 3).name -eq 'ai-routes' } catch { return $false }
}
function Start-Gateway {
  if (Test-Gateway) { return }
  Start-Process -FilePath $Node -ArgumentList "`"$Script`"", '--no-open', '--port', $Port -WindowStyle Hidden
}
function Stop-Gateway {
  if (-not (Test-Gateway)) { return }
  New-Item -ItemType File -Path (Join-Path $Data 'stop') -Force | Out-Null
}

if ($Do -ne 'tray') {
  if ($Do -eq 'start') { $env:PORT = $Port; Start-Gateway }
  if ($Do -eq 'stop') { Stop-Gateway }
  if ($Do -eq 'status') { if (Test-Gateway) { 'running' } else { 'stopped' } }
  return
}

Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$env:PORT = $Port
$mine = $false
$lock = New-Object System.Threading.Mutex($true, "gateway-ai-tray-$Port", [ref]$mine)
if (-not $mine) { return }   # already in the notification area

function New-Dot([System.Drawing.Color]$color) {
  $bitmap = New-Object System.Drawing.Bitmap 16, 16
  $g = [System.Drawing.Graphics]::FromImage($bitmap)
  $g.SmoothingMode = 'AntiAlias'
  $brush = New-Object System.Drawing.SolidBrush $color
  $g.FillEllipse($brush, 1, 1, 14, 14)
  $g.Dispose(); $brush.Dispose()
  return [System.Drawing.Icon]::FromHandle($bitmap.GetHicon())
}
$on = New-Dot ([System.Drawing.Color]::FromArgb(16, 185, 129))
$off = New-Dot ([System.Drawing.Color]::Gray)

$shortcut = Join-Path ([Environment]::GetFolderPath('Startup')) 'Gateway.lnk'
$icon = New-Object System.Windows.Forms.NotifyIcon
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$open = $menu.Items.Add('Open Gateway')
$start = $menu.Items.Add('Start server')
$stop = $menu.Items.Add('Stop server')
$atLogin = $menu.Items.Add('Start when I sign in')
$null = $menu.Items.Add('-')
$quit = $menu.Items.Add('Quit (the server keeps running)')

function Update-State {
  $running = Test-Gateway
  $icon.Icon = if ($running) { $on } else { $off }
  $icon.Text = if ($running) { "Gateway is running on port $Port" } else { 'Gateway is stopped' }
  $open.Enabled = $running
  $start.Enabled = -not $running
  $stop.Enabled = $running
  $atLogin.Checked = Test-Path $shortcut
}

$open.add_Click({ Start-Process $url })
$icon.add_DoubleClick({ if (Test-Gateway) { Start-Process $url } else { Start-Gateway } })
$start.add_Click({ Start-Gateway })
$stop.add_Click({ Stop-Gateway })
$atLogin.add_Click({
  if (Test-Path $shortcut) { Remove-Item $shortcut }
  else {
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
    $link.TargetPath = (Get-Command powershell.exe).Source
    $link.Arguments = "-NoProfile -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File `"$PSCommandPath`" -Node `"$Node`" -Script `"$Script`" -Data `"$Data`" -Port $Port"
    $link.WindowStyle = 7
    $link.Save()
  }
  Update-State
})
$quit.add_Click({ $icon.Visible = $false; [System.Windows.Forms.Application]::Exit() })

$icon.ContextMenuStrip = $menu
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 5000
$timer.add_Tick({ Update-State })
Start-Gateway
Update-State
$icon.Visible = $true
$timer.Start()
[System.Windows.Forms.Application]::Run()
$timer.Stop(); $icon.Dispose(); $lock.Dispose()
