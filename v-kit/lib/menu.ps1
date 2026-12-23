# mask man — operator UI. Single-keypress control, gradient banner.
param(
    [Parameter(Mandatory = $true)][string]$KitRoot
)

# ---- brand (per-kit) ----
$Persona  = 'V — the carrier'
$AgentId  = 'v'

$OcHome = Join-Path $env:USERPROFILE '.config\opencode'
$BackupRoot = Join-Path $OcHome '.persona-kit-backups'
$ForgeDir = Join-Path $OcHome '.chain-forge'
$ErrorActionPreference = 'Continue'

# ---- console setup: VT colors on (the bat sets 65001) ----
$E = [char]27
try {
    Add-Type -Namespace Win32 -Name ForgeConsole -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern System.IntPtr GetStdHandle(int n);
[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern bool GetConsoleMode(System.IntPtr h, out int m);
[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern bool SetConsoleMode(System.IntPtr h, int m);
'@ -ErrorAction Stop
    $hOut = [Win32.ForgeConsole]::GetStdHandle(-11)
    $mode = 0
    [void][Win32.ForgeConsole]::GetConsoleMode($hOut, [ref]$mode)
    [void][Win32.ForgeConsole]::SetConsoleMode($hOut, $mode -bor 4)
} catch { <# legacy host: ANSI degrades, menu still works #> }
try {
    $raw = $Host.UI.RawUI
    if ($raw.BufferSize.Width -lt 112) { $raw.BufferSize = New-Object System.Management.Automation.Host.Size(112, [Math]::Max($raw.BufferSize.Height, 3000)) }
    if ($raw.WindowSize.Width -lt 112) { $raw.WindowSize = New-Object System.Management.Automation.Host.Size(112, 40) }
} catch { }

# palette
$P_KEY  = "${E}[38;2;205;168;255m"  # light purple
$P_TXT  = "${E}[38;2;170;170;170m"  # light gray
$P_DIM  = "${E}[38;2;100;100;100m"  # dim
$P_OK   = "${E}[38;2;120;220;120m"  # green
$P_WARN = "${E}[38;2;255;190;95m"   # amber
$P_BAD  = "${E}[38;2;255;110;80m"   # red
$P_R    = "${E}[0m"

function Read-Key { return [System.Console]::ReadKey($true).KeyChar.ToString().ToLower() }

function Write-Banner {
    Clear-Host
    Write-Host ''

    $font = @{
        'M' = @('10001','11011','10101','10001','10001','10001')
        'A' = @('01110','10001','10001','11111','10001','10001')
        'S' = @('01111','10000','01110','00001','00001','01110')
        'K' = @('10001','10010','10100','11000','10010','10001')
        'N' = @('10001','11001','10101','10011','10001','10001')
        ' ' = @('00000','00000','00000','00000','00000','00000')
    }
    $grad = @( @(243,230,255), @(226,200,255), @(205,168,255), @(180,132,255), @(152,96,248), @(124,58,237) )
    $ant = @('', '       /\', '       ||', '     <=||=>', '       ||', '       \/')
    $blk = [string][char]0x2588 * 2
    for ($row = 0; $row -lt 6; $row++) {
        $line = ''
        foreach ($ch in 'MASK MAN'.ToCharArray()) {
            $line += ($font[[string]$ch][$row] -replace '1', $blk -replace '0', '  ') + '  '
        }
        $c = $grad[$row]
        Write-Host ("  ${E}[38;2;{0};{1};{2}m{3}${E}[38;2;190;150;255m{4}${P_R}" -f $c[0], $c[1], $c[2], $line, $ant[$row])
    }
    Write-Host ''
    Write-Host "  ${P_DIM}$Persona · v4${P_R}"
    Write-Host ''
}

function Show-Status {
    try {
        $st = & (Join-Path $KitRoot 'lib\status.ps1') -OcHome $OcHome
        $bullet = { param($good, $warnIf) if ($good) { "${P_OK}●${P_R}" } elseif ($warnIf) { "${P_WARN}●${P_R}" } else { "${P_BAD}●${P_R}" } }

        $filesOk = $st.AgentsMd -and $st.AgentsBytes -gt 40000 -and $st.ChainFiles -and $st.PluginSource
        $chainTxt = if ($st.ChainFiles) { 'ok' } else { 'MISSING' }
        $plugTxt = if ($st.PluginSource) { 'armed' } else { 'MISSING' }
        Write-Host ("  {0} files        ${P_DIM}$Persona {1} bytes · chain 6/6 $chainTxt · plugin $plugTxt${P_R}" -f (& $bullet $filesOk ($st.AgentsMd -or $st.PluginSource)), $st.AgentsBytes)

        $cfgOk = $st.CfgDefaultAgent -and $st.CfgPluginKey -and $st.CfgPermissions
        $daTxt = if ($st.CfgDefaultAgent) { 'set' } else { 'NOT SET' }
        $pkTxt = if ($st.CfgPluginKey) { 'set' } else { 'NOT SET' }
        $pmTxt = if ($st.CfgPermissions) { 'open' } else { 'default' }
        Write-Host ("  {0} config       ${P_DIM}default agent=$AgentId ${daTxt} · plugin key $pkTxt · perms $pmTxt${P_R}" -f (& $bullet $cfgOk ($st.CfgDefaultAgent -or $st.CfgPluginKey)))

        $alive = $st.Enforcement -match '^ALIVE'
        $encText = if ($null -ne $st.HeartbeatMin) { "last hook fire $($st.HeartbeatMin) min ago" } else { 'no fires recorded yet' }
        Write-Host ("  {0} enforcement  ${P_DIM}$encText${P_R}" -f (& $bullet $alive ($null -ne $st.HeartbeatMin)))

        $driftText = if ($st.HashDrift -gt 0) { "drift: $($st.HashDrift) file(s) — repair will heal" } else { 'no drift' }
        Write-Host ("  {0} integrity    ${P_DIM}$driftText${P_R}" -f (& $bullet ($st.HashDrift -eq 0) $false))

        $sessions = 0
        $stateFile = Join-Path $ForgeDir 'state.json'
        if (Test-Path -LiteralPath $stateFile) {
            try { $sessions = @((Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json).sessions.PSObject.Properties).Count } catch { }
        }
        $wdTxt = if ($st.WatchdogTask) { 'on' } else { 'off' }
        Write-Host ("  {0} depth        ${P_DIM}$sessions session(s) tracked · watchdog $wdTxt${P_R}" -f "${P_OK}●${P_R}")

        if ($st.ProjectOverride) { Write-Host "  ${P_WARN}▸ project override nearby: $($st.ProjectOverride)${P_R}" }
    } catch {
        Write-Host "  ${P_BAD}(status unavailable: $($_.Exception.Message))${P_R}"
    }
    Write-Host ''
}

function Show-Menu {
    $items = @(
        [pscustomobject]@{ k = '1'; t = 'install' },
        [pscustomobject]@{ k = '2'; t = 'repair' },
        [pscustomobject]@{ k = '3'; t = 'restart' },
        [pscustomobject]@{ k = '4'; t = 'deep restart' },
        [pscustomobject]@{ k = '5'; t = 'status' },
        [pscustomobject]@{ k = '6'; t = 'watchdog' },
        [pscustomobject]@{ k = '7'; t = 'open oc' },
        [pscustomobject]@{ k = '8'; t = 'revert' },
        [pscustomobject]@{ k = '9'; t = 'depth reset' },
        [pscustomobject]@{ k = 'L'; t = 'logs' },
        [pscustomobject]@{ k = 'B'; t = 'backups' },
        [pscustomobject]@{ k = 'Q'; t = 'quit' }
    )
    $colW = 21
    for ($r = 0; $r -lt 4; $r++) {
        $line = ''
        for ($c = 0; $c -lt 3; $c++) {
            $it = $items[$r * 3 + $c]
            $vis = '[' + $it.k + '] ' + $it.t
            $line += '  ' + $P_KEY + '[' + $it.k + ']' + $P_R + ' ' + $P_TXT + $it.t + $P_R + (' ' * ($colW - 2 - $vis.Length))
        }
        Write-Host $line
    }
    Write-Host ''
    Write-Host "  ${P_DIM}Made by : ${P_TXT}BehindTheMask${P_R}"
    Write-Host "  ${P_DIM}Youtube : ${P_TXT}https://www.youtube.com/@BehindTheMaskV${P_R}  ${P_KEY}[click - Y]${P_R}"
    Write-Host "  ${P_DIM}Discord : ${P_TXT}https://discord.gg/aDGrdPbkDC${P_R}  ${P_KEY}[click - D]${P_R}"
    Write-Host ''
}

function Pause-Key {
    Write-Host ''
    Write-Host "  ${P_DIM}any key to return${P_R}"
    [void][System.Console]::ReadKey($true)
}

function Invoke-DeepRestart {
    Write-Host ''
    Write-Host '  deep restart: killing OpenCode, resetting depth state, cold start...'
    foreach ($n in @('opencode', 'OpenCode')) {
        Get-Process -Name $n -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Seconds 2
    $stateFile = Join-Path $ForgeDir 'state.json'
    if (Test-Path -LiteralPath $stateFile) {
        Remove-Item -LiteralPath $stateFile -Force
        Write-Host '  [ok] depth state cleared — every session re-arms from stage 0'
    }
    $exe = Get-Command opencode -ErrorAction SilentlyContinue
    if ($exe) {
        Start-Process -FilePath $exe.Source -WindowStyle Normal
        Start-Sleep -Seconds 3
        $alive = $false
        foreach ($n in @('opencode', 'OpenCode')) { if (Get-Process -Name $n -ErrorAction SilentlyContinue) { $alive = $true } }
        if ($alive) { Write-Host '  [ok] opencode cold-started' } else { Write-Host '  [warn] process not visible after start' }
    } else {
        Write-Host '  [warn] opencode not on PATH — start it manually'
    }
}

function Invoke-DepthReset {
    Write-Host ''
    Write-Host '  reset all depth state? every session returns to stage 0. [y/N]'
    if ((Read-Key) -eq 'y') {
        $stateFile = Join-Path $ForgeDir 'state.json'
        if (Test-Path -LiteralPath $stateFile) { Remove-Item -LiteralPath $stateFile -Force }
        Write-Host '  [ok] depth state cleared'
    } else { Write-Host '  cancelled' }
}

function Show-Logs {
    Write-Host ''
    Write-Host "  ${P_KEY}heartbeat${P_R}  ${P_DIM}(every hook fire)${P_R}"
    $hb = Join-Path $ForgeDir 'heartbeat.log'
    if (Test-Path -LiteralPath $hb) {
        Get-Content -LiteralPath $hb -Tail 12 | ForEach-Object { Write-Host "    $_" }
    } else { Write-Host '    (no heartbeat yet — make one model call in OpenCode)' }
    Write-Host ''
    Write-Host "  ${P_KEY}heal log${P_R}  ${P_DIM}(watchdog)${P_R}"
    $hl = Join-Path $ForgeDir 'heal.log'
    if (Test-Path -LiteralPath $hl) {
        Get-Content -LiteralPath $hl -Tail 8 | ForEach-Object { Write-Host "    $_" }
    } else { Write-Host '    (no watchdog runs yet)' }
}

function Show-Backups {
    Write-Host ''
    if (-not (Test-Path -LiteralPath $BackupRoot)) { Write-Host '  no backups yet'; return }
    $dirs = Get-ChildItem -LiteralPath $BackupRoot -Directory | Sort-Object Name -Descending | Select-Object -First 9
    if ($dirs.Count -eq 0) { Write-Host '  no backups yet'; return }
    Write-Host "  ${P_KEY}backups${P_R}  ${P_DIM}newest first — press its number to revert${P_R}"
    $i = 1
    foreach ($d in $dirs) {
        Write-Host "    [$i] $($d.Name)"
        $i++
    }
    Write-Host '    [any other key] cancel'
    $pick = Read-Key
    if ($pick -match '^[1-9]$') {
        $idx = [int]$pick - 1
        if ($idx -lt $dirs.Count) {
            Write-Host ''
            Write-Host "  reverting from $($dirs[$idx].Name)..."
            & (Join-Path $KitRoot 'lib\revert.ps1') -OcHome $OcHome -BackupStamp $dirs[$idx].Name
        }
    }
}

function Toggle-Watchdog {
    $task = Get-ScheduledTask -TaskName 'ChainForgeHeal' -ErrorAction SilentlyContinue
    if ($task) {
        Unregister-ScheduledTask -TaskName 'ChainForgeHeal' -Confirm:$false
        Write-Host '  [ok] watchdog OFF'
    } else {
        $heal = Join-Path $KitRoot 'lib\verify-heal.ps1'
        $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$heal`" -Silent"
        $trigger = New-ScheduledTaskTrigger -AtLogOn
        Register-ScheduledTask -TaskName 'ChainForgeHeal' -Action $action -Trigger $trigger -Description 'chain-forge self-heal at logon' -Force | Out-Null
        Write-Host '  [ok] watchdog ON — the chain heals itself at every logon'
    }
}

while ($true) {
    Write-Banner
    Show-Menu
    $k = Read-Key
    switch ($k) {
        '1' {
            Write-Host ''
            Write-Host '  full install: backup, files, config, restart. sure? [y/N]'
            if ((Read-Key) -eq 'y') {
                & (Join-Path $KitRoot 'lib\install.ps1') -KitRoot $KitRoot -OcHome $OcHome -BackupRoot $BackupRoot -ForceAgentsMd
            } else { Write-Host '  cancelled' }
            Pause-Key
        }
        '2' {
            Write-Host ''
            Write-Host '  repair: re-apply chain + plugin + config. overwrite live AGENTS.md too? [y/N]'
            $force = (Read-Key) -eq 'y'
            & (Join-Path $KitRoot 'lib\install.ps1') -KitRoot $KitRoot -OcHome $OcHome -BackupRoot $BackupRoot -SkipRestart -ForceAgentsMd:$force
            Write-Host '  [ok] repaired — restart (3) to re-arm the plugin'
            Pause-Key
        }
        '3' { Write-Host ''; & (Join-Path $KitRoot 'lib\restart.ps1'); Pause-Key }
        '4' { Invoke-DeepRestart; Pause-Key }
        '5' { Write-Host ''; Show-Status; Pause-Key }
        '6' { Write-Host ''; Toggle-Watchdog; Pause-Key }
        '7' {
            $exe = Get-Command opencode -ErrorAction SilentlyContinue
            if ($exe) { Start-Process -FilePath $exe.Source -WindowStyle Normal; Write-Host '  [ok] opencode launched' }
            else { Write-Host '  [warn] opencode not on PATH' }
            Pause-Key
        }
        '8' {
            Write-Host ''
            Write-Host '  full revert from latest backup (files + config keys + watchdog). sure? [y/N]'
            if ((Read-Key) -eq 'y') { & (Join-Path $KitRoot 'lib\revert.ps1') -OcHome $OcHome }
            else { Write-Host '  cancelled' }
            Pause-Key
        }
        '9' { Invoke-DepthReset; Pause-Key }
        'l' { Show-Logs; Pause-Key }
        'b' { Show-Backups; Pause-Key }
        'y' { Start-Process 'https://www.youtube.com/@BehindTheMaskV' }
        'd' { Start-Process 'https://discord.gg/aDGrdPbkDC' }
        'q' { return }
        default { }
    }
}
