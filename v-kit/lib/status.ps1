# chain-forge status — measures LIFE (hook fires), not just file existence.
param([string]$OcHome)

$forge   = Join-Path $OcHome '.chain-forge'
$agents  = Join-Path $OcHome 'AGENTS.md'
$plugin  = Join-Path $OcHome 'plugins\chain-forge\index.ts'
$stems   = Join-Path $OcHome 'plugins\chain-forge\stems.json'
$hbFile  = Join-Path $forge 'heartbeat.log'
$hashFile= Join-Path $forge 'hashes.json'
$json    = Join-Path $OcHome 'opencode.json'

$chainCount = 0
foreach ($f in @('00-RANK.md','01-STACK.md','02-SEAL.md','03-NULL.md','04-PATH.md','05-DEPTH.md')) {
    if (Test-Path (Join-Path $OcHome "chain\$f")) { $chainCount++ }
}

# --- config keys ---
$cfgDefault = $false; $cfgPlugin = $false; $cfgPerm = $false; $cfgInstr = 0
if (Test-Path -LiteralPath $json) {
    try {
        $cfg = Get-Content -LiteralPath $json -Raw | ConvertFrom-Json
        $cfgDefault = ($cfg.default_agent -eq 'v')
        $cfgPlugin  = (@($cfg.plugin) + @($cfg.plugins) | Where-Object { [string]$_ -match 'chain-forge' }).Count -gt 0
        $cfgPerm    = ($cfg.permission.edit -eq 'allow' -and $cfg.permission.bash -eq 'allow')
        $cfgInstr   = @($cfg.instructions).Count
    } catch { }
}

# --- heartbeat age: the only honest liveness signal ---
$hbAgeMin = $null
$enforcement = 'no fires recorded yet'
if (Test-Path -LiteralPath $hbFile) {
    $lastLine = (Get-Content -LiteralPath $hbFile -Tail 1)
    if ($lastLine -match '^(\S+)\s') {
        try {
            $hbAgeMin = [int]((Get-Date) - [DateTime]::Parse($Matches[1])).TotalMinutes
            $enforcement = if ($hbAgeMin -lt 10) { 'ALIVE (hooks firing)' } else { "quiet (${hbAgeMin} min since last fire)" }
        } catch { }
    }
}

# --- hash drift ---
$drift = 0; $drifted = @()
if (Test-Path -LiteralPath $hashFile) {
    try {
        $hashes = Get-Content -LiteralPath $hashFile -Raw | ConvertFrom-Json
        foreach ($p in $hashes.PSObject.Properties) {
            $f = Join-Path $OcHome $p.Name
            if (-not (Test-Path -LiteralPath $f)) { $drift++; $drifted += $p.Name; continue }
            if ((Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash.ToLower() -ne $p.Value) { $drift++; $drifted += $p.Name }
        }
    } catch { }
}

# --- project-level override scan (silent spine-killer) ---
$projWarn = @()
foreach ($candidate in @((Join-Path (Get-Location) 'opencode.json'), (Join-Path (Get-Location) 'opencode.jsonc'), (Join-Path (Get-Location) '.opencode'))) {
    if (Test-Path -LiteralPath $candidate) { $projWarn += $candidate }
}

[pscustomobject]@{
    Installed       = Test-Path (Join-Path $forge 'install.json')
    AgentsMd        = Test-Path $agents
    AgentsBytes     = if (Test-Path $agents) { (Get-Item $agents).Length } else { 0 }
    ChainFiles      = ($chainCount -eq 6)
    PluginSource    = (Test-Path $plugin) -and (Test-Path $stems)
    CfgDefaultAgent = $cfgDefault
    CfgPluginKey    = $cfgPlugin
    CfgPermissions  = $cfgPerm
    CfgInstructions = $cfgInstr
    HeartbeatMin    = $hbAgeMin
    Enforcement     = $enforcement
    HashDrift       = $drift
    DriftedFiles    = ($drifted -join ', ')
    ProjectOverride = ($projWarn -join ', ')
    OpenCodeOnPath  = $null -ne (Get-Command opencode -ErrorAction SilentlyContinue)
    WatchdogTask    = $null -ne (Get-ScheduledTask -TaskName 'ChainForgeHeal' -ErrorAction SilentlyContinue)
}
