# 本地启动 TokensCowork 0.8 开发版（官方 DeepSeek Harness 桌面端 + 产品覆盖，staging 版），不打安装包。
#
# 用法（在仓库根目录）：
#   powershell -ExecutionPolicy Bypass -File scripts\dev-desktop.ps1            # 需要时装配 / 构建，然后启动（真实数据）
#   powershell -ExecutionPolicy Bypass -File scripts\dev-desktop.ps1 -Sandbox   # 隔离沙箱数据，不碰 ~/.tokenscowork 与 ~/.dsh
#   powershell -ExecutionPolicy Bypass -File scripts\dev-desktop.ps1 -Prepare   # 强制全量重新装配 staging（清掉编译缓存，stage + 安装 + 构建）
#   powershell -ExecutionPolicy Bypass -File scripts\dev-desktop.ps1 -Build     # 不重新装配，只重新构建（在 staging 里直接改了源码时）
#   powershell -ExecutionPolicy Bypass -File scripts\dev-desktop.ps1 -NoLaunch  # 只装配 / 构建，不启动
#   powershell -ExecutionPolicy Bypass -File scripts\dev-desktop.ps1 -WhatIf    # 只打印将要做的事：不装配、不构建、不迁移、不启动
#   powershell -ExecutionPolicy Bypass -File scripts\dev-desktop.ps1 -Force     # 已装的 0.8 TokensCowork 正在运行时，由脚本关闭它
#   powershell -ExecutionPolicy Bypass -File scripts\dev-desktop.ps1 -DevTools  # 打开开发者工具（官方启动器默认打开，这里默认关）
#
# 装配：staging 是 deepseek-harness 固定提交的 git worktree（默认 .build\official），
#   node build\build.mjs stage（重置 + 全部产品覆盖 + 产品锁）→ pnpm install --frozen-lockfile
#   → pnpm run build:artifacts + 桌面端 build（同官方 pnpm run dev:desktop）→ 产品市场包 build。
#   product.json、build\modules、build\pipeline、packages\ 有变化（按内容指纹）或 staging 不在固定提交时自动重新装配；
#   改了覆盖后不用加 -Prepare。注意 stage 会清掉 staging 里未登记的改动——在 staging 里试改源码只用 -Build，
#   最终务必落回 build\modules 的覆盖。内存紧张：装配 / 构建期间别同时跑其他大构建（check / package）。
# 启动：pnpm run start:desktop（官方开发启动器 apps\desktop\scripts\dev.ts --skip-build），关闭应用即退出脚本。
#
# 数据模式：
# - 真实数据（默认）：Harness 目录 = ~/.tokenscowork（与 0.8 安装包相同）。首次启动前按安装包首次启动的同一份代码
#   从 0.7.x 的 ~/.dsh（或 0.7 恢复界面记录的目录）复制会话、登录、工作区、技能等；~/.dsh 只读、不改动，
#   0.7.x 照常可用。目录里只有 0.7 插件自己的数据（如 runzhou-report）时照常迁入并保留这些数据。
#   Electron 浏览器数据在 .build\dev-official\electron-user-data，不用已装应用的 %APPDATA%\TokensCowork，
#   所以已装的 0.7.x 可以同时开着（首次迁移时建议先退出它，避免复制到写了一半的会话）。
#   已装的是 0.8 时两者共用 ~/.tokenscowork，必须先退出它，或加 -Force 由脚本关闭。
# - -Sandbox：数据都在 .build\dev-sandbox-official\（删掉即重置），不迁移，首启是全新用户。
#
# 插件回归（与 0.7.x 同名开关，在装配 / 构建之后、启动之前跑；任何一个插件红就停下不启动）：
#   -CheckPlugins       内置插件 + 市场插件在这个 staging 的真实宿主上跑契约用例（npm run check:host）
#   -TestPlugins        内置插件的功能回归（npm run test:cases，宿主用例同样用这个 staging）
#   -TestMarketPlugins  只跑市场插件的契约用例
#   都是 node build\pipeline\plugin-gate.mjs（报告在 .build\plugin-gate\）。-Watch 仍只有 0.7.x（release/0.7）有。

[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [ValidatePattern('^official(?:-[a-zA-Z0-9][a-zA-Z0-9-]*)?$')]
  [string]$StageName = 'official',
  [switch]$Prepare,
  [switch]$Sandbox,
  [switch]$Build,
  [switch]$NoLaunch,
  [switch]$Force,
  [switch]$DevTools,
  # 真实数据已是默认行为，保留本开关只为兼容 0.7 的用法，传了不报错。
  [switch]$RealData,
  # 0.7 专有，0.8 上没有对应：给出说明后退出。
  [switch]$Watch,
  # 插件回归（build\pipeline\plugin-gate.mjs），在启动前跑。
  [switch]$CheckPlugins,
  [switch]$TestPlugins,
  [switch]$TestMarketPlugins
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$stage = Join-Path (Join-Path $root '.build') $StageName
$env:TOKENSCOWORK_STAGE = $stage
$dryRun = [bool]$WhatIfPreference
# 进程查询用到 CimCmdlets；在 -WhatIf 下自动加载它会把每条别名都打印成 "What if: Set Alias"，先静默加载。
$WhatIfPreference = $false
Import-Module CimCmdlets -ErrorAction SilentlyContinue
$WhatIfPreference = $dryRun

if ($StageName -eq 'official-doctor') {
  Write-Host 'dev-desktop: .build\official-doctor 是 doctor 体检专用的 staging，换一个 -StageName。' -ForegroundColor Red
  exit 1
}
if ($Sandbox -and $RealData) {
  Write-Host 'dev-desktop: -Sandbox 与 -RealData 互斥。' -ForegroundColor Red
  exit 1
}
if ($Watch) {
  Write-Host 'dev-desktop: -Watch 是 0.7.x 开发脚本的开关，0.8 没有对应。' -ForegroundColor Red
  Write-Host '            0.8：改了覆盖直接重跑本脚本（按内容指纹自动重新装配）；0.7.x 维护请在 release/0.7 分支的检出上运行该分支的脚本。' -ForegroundColor Yellow
  exit 1
}

$product = Get-Content -LiteralPath (Join-Path $root 'product.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$productName = $product.product.name
$harness = Join-Path $root $product.harness.path
if (-not (Test-Path (Join-Path $harness 'package.json'))) {
  Write-Host "dev-desktop: 子模块 $($product.harness.path) 未检出。先运行：git submodule update --init --recursive" -ForegroundColor Red
  exit 1
}

function Invoke-Node {
  param([string[]]$Arguments)
  # legacy-home-migration.ts 按 ES 模块直接加载（Node 自带的类型剥离），关掉随之而来的模块类型提示。
  $output = & node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON @Arguments
  if ($LASTEXITCODE -ne 0) { throw "dev-desktop: node $($Arguments -join ' ') 失败（退出码 $LASTEXITCODE）" }
  return ($output -join "`n")
}

function Invoke-Step {
  param([string]$Label, [string]$Dir, [string]$Cmd)
  if (-not $PSCmdlet.ShouldProcess("$Dir> $Cmd", $Label)) { return }
  Write-Host "==> $Label" -ForegroundColor Cyan
  Push-Location $Dir
  cmd /d /s /c $Cmd
  $code = $LASTEXITCODE
  Pop-Location
  if ($code -ne 0) {
    Write-Host "dev-desktop: '$Label' 失败（退出码 $code）" -ForegroundColor Red
    exit 1
  }
}

# 本脚本上一轮留下的开发实例：按可执行文件路径认领，只有 staging 里的 electron 才算（只按 PID 关闭）。
function Get-StageAppProcess {
  $prefix = "$stage\"
  return @(
    Get-CimInstance Win32_Process -Filter "Name='electron.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) } |
      ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }
  )
}

# 已安装且正在运行的 0.8+ TokensCowork：它与真实数据模式共用 ~/.tokenscowork。0.7.x 用 ~/.dsh，不冲突。
function Get-InstalledProductProcess {
  return @(
    Get-Process $productName -ErrorAction SilentlyContinue | Where-Object {
      $version = $null
      try { $version = $_.MainModule.FileVersionInfo.ProductVersion } catch {}
      if (-not $version) { try { $version = (Get-Item -LiteralPath $_.Path).VersionInfo.ProductVersion } catch {} }
      $major = 0; $minor = 0
      if ($version -match '^(\d+)\.(\d+)') { $major = [int]$Matches[1]; $minor = [int]$Matches[2] }
      # 读不到版本时按 0.8+ 处理，宁可多提示一次。
      (-not $version) -or $major -gt 0 -or $minor -ge 8
    }
  )
}

# 先请求正常关闭，让应用把会话与配置落盘，超时才按 PID 强制结束。
function Stop-AppProcess {
  param([System.Diagnostics.Process[]]$Processes, [int]$TimeoutSeconds = 12)
  foreach ($p in $Processes) { try { $p.CloseMainWindow() | Out-Null } catch {} }
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  foreach ($p in $Processes) {
    $remaining = [int][math]::Max(0, ($deadline - (Get-Date)).TotalMilliseconds)
    try { $p.WaitForExit($remaining) | Out-Null } catch {}
  }
  foreach ($p in $Processes) {
    try { if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force -ErrorAction Stop } } catch {}
  }
}

function Stop-StaleDevApp {
  $stale = Get-StageAppProcess
  if ($stale.Count -eq 0) { return }
  if ($PSCmdlet.ShouldProcess("PID $($stale.Id -join ', ')", '关闭上一轮 dev 实例')) {
    Write-Host "==> 关闭上一轮 dev 实例（PID $($stale.Id -join ', ')）" -ForegroundColor Cyan
    Stop-AppProcess $stale
  }
}

# 返回 $false 表示真实数据仍被已装的 0.8 占用，由调用方退出。
function Clear-ConflictingApp {
  Stop-StaleDevApp
  if ($Sandbox) { return $true }
  $installed = Get-InstalledProductProcess
  if ($installed.Count -eq 0) { return $true }
  if ($Force) {
    if ($PSCmdlet.ShouldProcess("PID $($installed.Id -join ', ')", "关闭已安装的 $productName")) {
      Write-Host "==> -Force：关闭已安装的 $productName（PID $($installed.Id -join ', ')）" -ForegroundColor Yellow
      Stop-AppProcess $installed
      if ((Get-InstalledProductProcess).Count -gt 0) {
        Write-Host "dev-desktop: 已安装的 $productName 未能退出，请手动关闭（含托盘）。" -ForegroundColor Red
        return $false
      }
    }
    return $true
  }
  Write-Host "dev-desktop: 已安装的 $productName 0.8 正在运行（PID $($installed.Id -join ', ')），它与真实数据模式共用 ~/.tokenscowork。" -ForegroundColor Red
  Write-Host '            请先完全退出它（含托盘）；让脚本代为关闭：-Force；只验功能：-Sandbox' -ForegroundColor Yellow
  return $false
}

# ---- 1. 装配 / 构建 -------------------------------------------------------
$status = Invoke-Node @((Join-Path $root 'build\pipeline\dev-desktop.mjs'), 'status') | ConvertFrom-Json
$needStage = [bool]$Prepare -or $status.needsStage
$needInstall = $needStage -or $status.needsInstall
$needMarket = -not $needStage -and [bool]$status.needsMarket
$needBuild = [bool]$Build -or $needStage -or $status.needsBuild
Write-Host "==> staging：$stage（固定 $($product.harness.tag)）" -ForegroundColor Cyan
if ($Prepare) { Write-Host '    -Prepare：重新装配' -ForegroundColor DarkGray }
foreach ($reason in $status.reasons) { Write-Host "    需要重新装配：$reason" -ForegroundColor DarkGray }
foreach ($missing in $status.missingOutputs) { Write-Host "    缺少构建产物：$missing" -ForegroundColor DarkGray }
if ($needMarket) { Write-Host '    只有市场包源码变化：只重新构建市场（约半分钟）' -ForegroundColor DarkGray }
if (-not ($needStage -or $needInstall -or $needBuild -or $needMarket)) { Write-Host '    已是最新，直接启动' -ForegroundColor DarkGray }

if ($needStage -or $needInstall -or $needBuild -or $needMarket) {
  # 装配会重置 staging、构建会改写产物：先关掉从这个 staging 跑起来的上一轮实例。
  Stop-StaleDevApp
  # 先作废上次的装配记录：这一轮中途被打断时，staging 可能已被重置一半，下次必须重新装配。
  Remove-Item -LiteralPath "$stage.dev-stamp.json" -Force -ErrorAction SilentlyContinue
}
if ($needStage) {
  # --keep-build-cache：保留上次的编译产物，只重编变了的包（CI / 打包仍全量）。-Prepare 时全量重来。
  $stageCommand = if ($Prepare) { 'node build\build.mjs stage' } else { 'node build\build.mjs stage --keep-build-cache' }
  Invoke-Step '装配 staging（重置到固定提交 + 产品覆盖 + 产品锁）' $root $stageCommand
}
if ($needInstall) {
  # CI=true：上游 postinstall 不往 staging worktree 装 git hooks（与 build.mjs 相同）。
  Invoke-Step '安装依赖（pnpm install --frozen-lockfile，首次约 5–10 分钟）' $stage 'set CI=true&& pnpm install --frozen-lockfile'
}
if ($needMarket -and -not $needBuild) {
  Invoke-Step '同步市场包源码' $root 'node build\pipeline\dev-desktop.mjs sync-market'
  Invoke-Step "构建产品插件市场（$($product.officialBase.market.package)）" $stage "pnpm --dir tokenscowork/packages/$($product.officialBase.market.directory) run build"
}
if ($needBuild) {
  Invoke-Step '构建运行产物（pnpm run build:artifacts，同官方 dev:desktop）' $stage 'pnpm run build:artifacts'
  Invoke-Step '构建桌面端（@deepseek-ai/dsh-desktop build）' $stage 'pnpm --filter @deepseek-ai/dsh-desktop run build'
  Invoke-Step "构建产品插件市场（$($product.officialBase.market.package)）" $stage "pnpm --dir tokenscowork/packages/$($product.officialBase.market.directory) run build"
}
if ($needStage -or $needInstall -or $needBuild -or $needMarket) {
  if ($PSCmdlet.ShouldProcess($stage, '记录装配输入指纹')) {
    $after = Invoke-Node @((Join-Path $root 'build\pipeline\dev-desktop.mjs'), 'status') | ConvertFrom-Json
    if ($after.missingOutputs.Count -gt 0) {
      Write-Host "dev-desktop: 构建完成后仍缺少：$($after.missingOutputs -join ', ')" -ForegroundColor Red
      exit 1
    }
    Invoke-Node @((Join-Path $root 'build\pipeline\dev-desktop.mjs'), 'stamp') | Out-Null
  }
}

# ---- 1b. 插件回归（-CheckPlugins / -TestPlugins / -TestMarketPlugins）------------
$gates = @()
if ($CheckPlugins) { $gates += 'contracts' }
if ($TestMarketPlugins -and -not $CheckPlugins) { $gates += 'contracts --kind market' }
if ($TestPlugins) { $gates += 'cases' }
foreach ($gate in $gates) {
  Invoke-Step "插件回归：plugin-gate $gate（真实宿主 = 这个 staging）" $root "node build\pipeline\plugin-gate.mjs $gate"
}

# ---- 2. 数据目录 ----------------------------------------------------------
$realAppData = [Environment]::GetFolderPath('ApplicationData')
if ($Sandbox) {
  $dataRoot = Join-Path (Join-Path $root '.build') $(if ($StageName -eq 'official') { 'dev-sandbox-official' } else { "dev-sandbox-$StageName" })
  $dshHome = Join-Path $dataRoot 'home'
  $userData = Join-Path $dataRoot 'electron-user-data'
} else {
  $dataRoot = Join-Path (Join-Path $root '.build') $(if ($StageName -eq 'official') { 'dev-official' } else { "dev-$StageName" })
  $dshHome = Join-Path $HOME $product.officialBase.home.directoryName
  $userData = Join-Path $dataRoot 'electron-user-data'
}

if ($NoLaunch) {
  Write-Host "==> -NoLaunch：staging 已就绪，不启动。启动时：Harness 目录 $dshHome，浏览器数据 $userData" -ForegroundColor Green
  exit 0
}

if (-not (Clear-ConflictingApp)) { exit 1 }

if ($Sandbox) {
  Write-Host "==> 沙箱模式：数据在 $dataRoot（删掉该目录即彻底重置）" -ForegroundColor Cyan
} else {
  Write-Host '==> 真实数据模式' -ForegroundColor Yellow
  $homeArgs = @((Join-Path $root 'build\pipeline\dev-desktop.mjs'), 'home', '--home', $dshHome, '--app-data', (Join-Path $realAppData $productName))
  if ($dryRun) { $homeArgs += '--dry-run' }
  $migration = Invoke-Node $homeArgs | ConvertFrom-Json
  switch ($migration.status) {
    'migrated' { Write-Host "    已从 $($migration.from) 迁入：$($migration.copied -join ', ')（旧目录未改动）" -ForegroundColor Green }
    'would-migrate' { Write-Host "    将从 $($migration.from) 迁入 $($migration.into)（保留已有：$($migration.existingEntriesKept -join ', ')）" -ForegroundColor Yellow }
    'failed' {
      Write-Host "dev-desktop: 0.7.x 数据迁移失败：$($migration.error)（旧目录未改动，下次启动重试）" -ForegroundColor Red
      exit 1
    }
    default { Write-Host "    迁移：$($migration.reason)" -ForegroundColor DarkGray }
  }
}
Write-Host "    DSH home  = $dshHome" -ForegroundColor DarkGray
Write-Host "    userData  = $userData" -ForegroundColor DarkGray

# ---- 3. 启动 --------------------------------------------------------------
if ($PSCmdlet.ShouldProcess("$stage> pnpm run start:desktop", "启动 $productName 开发版")) {
  New-Item -ItemType Directory -Force $userData | Out-Null
  if ($Sandbox) { New-Item -ItemType Directory -Force $dshHome | Out-Null }
  # 官方启动器不设 DSH_HOME 时会用 ~/.dsh（0.7.x 的数据），所以这里总是显式指定。
  $env:DSH_HOME = $dshHome
  $env:DSH_DESKTOP_USER_DATA_DIR = $userData
  $env:DSH_DESKTOP_OPEN_DEVTOOLS = $(if ($DevTools) { '1' } else { '0' })
  Remove-Item Env:CI -ErrorAction SilentlyContinue
  # 官方启动器的调试端口固定为 9229 / 9222 / 9230（apps\desktop\scripts\dev.ts:65-67，可用环境变量覆盖）。
  # 端口被别的程序占用时（例如开着远程调试的 Chrome 占 9222），Electron 会报 bind() / devtools 错误，
  # 所以启动前逐个检查，被占就改用后面第一个空闲端口。用户自己设置的环境变量保持不变。
  $usedPorts = @()
  foreach ($debug in @(@('DSH_DESKTOP_MAIN_INSPECT_PORT', 9229), @('DSH_DESKTOP_RENDERER_DEBUG_PORT', 9222), @('DSH_DESKTOP_HOST_INSPECT_PORT', 9230))) {
    $name, $preferred = $debug
    $configured = [Environment]::GetEnvironmentVariable($name)
    if ($configured) { $usedPorts += [int]$configured; continue }
    $port = $preferred
    for ($candidate = $preferred; $candidate -lt $preferred + 200; $candidate++) {
      if (($usedPorts -contains $candidate) -or (@(9229, 9222, 9230) -contains $candidate -and $candidate -ne $preferred)) { continue }
      $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $candidate)
      try { $listener.Start(); $port = $candidate; break } catch { } finally { try { $listener.Stop() } catch { } }
    }
    if ($port -ne $preferred) { Write-Host "    调试端口 $preferred 已被占用，改用 $port（$name）" -ForegroundColor DarkGray }
    Set-Item -Path "Env:$name" -Value ([string]$port)
    $usedPorts += $port
  }
  Write-Host "==> 启动 $productName 开发版（关闭应用即退出脚本）" -ForegroundColor Cyan
  Push-Location $stage
  pnpm run start:desktop
  $code = $LASTEXITCODE
  Pop-Location
  exit $code
}
