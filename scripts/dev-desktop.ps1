# 日常启动：在 TokensCowork 目录运行 .\scripts\dev-desktop.ps1。
# 使用本机的 0.8.5 本地测试版和原有 0.8 数据，不重建、不迁移、不关闭其他窗口。
# 下列显式开发参数保留 0.7 原有行为。

# 旧版开发选项（仅在显式传参时使用）
#
# 用法（在仓库根目录）：
#   powershell -File scripts\dev-desktop.ps1 -StageName desktop  # 启动旧版开发环境
#   powershell -File scripts\dev-desktop.ps1 -Watch       # 热加载：改代码自动重编，窗口内 Ctrl+R 生效
#   powershell -File scripts\dev-desktop.ps1 -Build       # 改了代码、没开 -Watch 时，强制重建再启动
#   powershell -File scripts\dev-desktop.ps1 -Sandbox     # 用隔离沙箱数据（不碰 ~/.dsh，可与已装应用同时跑）
#   powershell -File scripts\dev-desktop.ps1 -Prepare     # 强制重新装配（默认会检测输入变化）
#   powershell -File scripts\dev-desktop.ps1 -Force       # 连已安装的 TokensCowork 一起关掉再启动
#   powershell -File scripts\dev-desktop.ps1 -CheckPlugins       # 启动前秒级速查：哪些插件会被宿主停用
#   powershell -File scripts\dev-desktop.ps1 -TestPlugins        # 启动前跑全部内置插件的自动化测试（同发布构建）
#   powershell -File scripts\dev-desktop.ps1 -TestMarketPlugins  # 启动前跑当前 Profile 已装市场插件的自动化测试
#
# 插件测试（可同时传两个开关；有失败就不启动，报告在 .build/plugin-tests/）：
# - 内置插件按已提交的 product.json（HEAD）锁定的提交测试，与发布构建一致；未提交的锁定版本改动不在其中。
# - 市场插件按当前数据模式的 Profile（真实或 -Sandbox）里已装的版本，拉取其仓库的对应标签测试；
#   拿不到源码（无权限、无标签）记为未测，不阻断启动。
#
# 热加载范围：
# - 市场客户端 / 桌面渲染层（.build/desktop/*/src 下的 client、native-ui 代码）：
#   保存后 watcher 自动重编，回应用窗口按 Ctrl+R 即见效果。
# - Electron 主进程代码：watcher 会自动重编，但要关掉应用重新跑本脚本（默认即秒起）。
# - overlay（build/modules/**）：检测到变化后自动重新装配；-Prepare 可强制执行。
#   在 staging 里直接改源码迭代最快，但最终务必落回 overlay，否则下次装配即丢失。
#
# 数据模式：
# - 真实数据（默认）：与已装应用共用 %APPDATA%\TokensCowork 和 ~/.dsh，验证的是真实
#   Profile 与真实配置，因此必须独占运行：上一轮本脚本留下的实例会被自动关闭，
#   已装应用默认只提示，要脚本代为关闭请加 -Force。
# - -Sandbox：数据在 .build/dev-sandbox/，首启使用产品默认 Profile，删目录即重置；
#   与已装应用数据隔离，两者可同时运行。
#
# 注意：.build/desktop 是共享工作区，别在另一会话装配/打包时同时跑本脚本。

param(
  [ValidatePattern('^desktop(?:-[a-zA-Z0-9][a-zA-Z0-9-]*)?$')]
  [string]$StageName = 'desktop',
  [switch]$Prepare,
  [switch]$Sandbox,
  [switch]$Build,
  [switch]$Watch,
  # 真实数据已是默认行为，保留本开关只为兼容旧用法，传了不报错。
  [switch]$RealData,
  # 允许脚本替你关掉已安装的 TokensCowork（它可能正开着真实工作，故不设为默认）。
  [switch]$Force,
  # 启动前跑插件自动化测试；耗时较长，故不设为默认。
  [switch]$TestPlugins,
  [switch]$TestMarketPlugins,
  # 秒级速查：调用宿主自己的兼容判定，列出会被停用的插件；不跑插件测试。
  [switch]$CheckPlugins
)

$ErrorActionPreference = 'Stop'
# Local daily launcher. Keep the legacy development switches below intact.
if ($PSBoundParameters.Count -eq 0) {
  $version = '0.8.5-local'
  $appDir = Join-Path $env:LOCALAPPDATA "TokensCowork-Local\versions\$version"
  $exe = Join-Path $appDir 'TokensCowork.exe'
  $data = Join-Path $HOME '.tokenscowork'
  $profile = Join-Path $env:APPDATA 'TokensCowork'
  Write-Host "==> [1/3] 检查 TokensCowork $version 程序文件" -ForegroundColor Cyan
  foreach ($required in @($exe, "$appDir\resources\app.asar")) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
      throw "缺少程序文件，已停止启动：$required"
    }
  }
  Write-Host '==> [2/3] 检查原有用户配置和插件清单' -ForegroundColor Cyan
  foreach ($required in @("$data\profiles\desktop\package.json", "$profile\Preferences")) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
      throw "缺少原配置，已停止启动：$required"
    }
  }
  Write-Host "==> [3/3] 启动 TokensCowork $version，等待窗口出现…" -ForegroundColor Cyan
  $start = New-Object System.Diagnostics.ProcessStartInfo
  $start.FileName = $exe
  $start.WorkingDirectory = $appDir
  $start.UseShellExecute = $false
  $start.Arguments = '--user-data-dir="' + $profile + '" --no-first-run'
  $start.EnvironmentVariables['DSH_HOME'] = $data
  $start.EnvironmentVariables['DSH_DESKTOP_USER_DATA_DIR'] = $profile
  $start.EnvironmentVariables.Remove('ELECTRON_RUN_AS_NODE')
  $start.EnvironmentVariables.Remove('DSH_DESKTOP_OPEN_DEVTOOLS')
  if (-not ('TokensCoworkDesktopLifetime' -as [type])) {
    Add-Type -Path (Join-Path $PSScriptRoot 'DesktopLifetime.cs')
  }
  # Serialize the check and launch, including two commands issued at the same time.
  $gate = [Threading.Mutex]::new($false, 'Local\TokensCowork-Desktop-Launch')
  $locked = $false
  $job = $null
  $app = $null
  try {
    try { $locked = $gate.WaitOne(10000) }
    catch [Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { throw '另一个启动脚本正在检查应用，请稍后重试。' }
    $existing = Get-CimInstance Win32_Process -Filter "Name='TokensCowork.exe'" |
      Where-Object {
        $_.ExecutablePath -and $_.CommandLine -notmatch '\s--type=' -and
        $_.CommandLine -match '(?:^|\s)--user-data-dir=(?:"([^"]+)"|(\S+))' -and
        ($Matches[1] -eq $profile -or $Matches[2] -eq $profile)
      } | Select-Object -First 1
    if ($existing) {
      $owner = Get-Process -Id $existing.ProcessId -ErrorAction SilentlyContinue
      if ($owner -and $owner.Path -ne $exe) {
        Write-Warning "其他版本正在使用原配置（PID $($owner.Id)）。请保存工作并完全退出后，再运行本脚本启动 $version。"
        return
      }
      if ($owner -and $owner.Path -eq $exe) {
        if ([TokensCoworkDesktopLifetime]::Activate($owner)) {
          Write-Host "==> TokensCowork $version 已在运行，已调出原窗口（PID $($owner.Id)）" -ForegroundColor Green
        } else {
          Write-Host "==> TokensCowork $version 已在运行（PID $($owner.Id)），请查看任务栏或托盘。" -ForegroundColor Yellow
        }
        return
      }
    }
    $job = [TokensCoworkDesktopLifetime]::CreateJob()
    $app = [TokensCoworkDesktopLifetime]::StartAttached($job, $start)
    $gate.ReleaseMutex()
    $locked = $false

    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    $handle = [IntPtr]::Zero
    while (-not $app.WaitForExit(300)) {
      $app.Refresh()
      if ($handle -eq [IntPtr]::Zero) {
        $handle = $app.MainWindowHandle
        if ($handle -ne [IntPtr]::Zero) {
          Write-Host "==> TokensCowork $version 窗口已打开（PID $($app.Id)）" -ForegroundColor Green
          Write-Host '    关闭窗口或按 Ctrl+C 退出。关闭终端也会结束本次启动的应用。' -ForegroundColor DarkGray
        } elseif ([DateTime]::UtcNow -gt $deadline) {
          Write-Warning "30 秒内未检测到 $version 窗口，继续等待。"
          $deadline = [DateTime]::MaxValue
        }
      } elseif ([TokensCoworkDesktopLifetime]::IsWindow($handle) -and -not [TokensCoworkDesktopLifetime]::IsWindowVisible($handle)) {
        # Desktop normally hides to tray on X. Minimized windows remain visible.
        if (-not $app.WaitForExit(1500) -and [TokensCoworkDesktopLifetime]::IsWindow($handle) -and
            -not [TokensCoworkDesktopLifetime]::IsWindowVisible($handle)) { break }
      }
    }
    if ($handle -eq [IntPtr]::Zero -and $app.ExitCode -ne 0) {
      throw "TokensCowork 启动失败，退出码 $($app.ExitCode)。"
    }
  } finally {
    if ($locked) { $gate.ReleaseMutex() }
    $gate.Dispose()
    if ($job) { $job.Dispose() }
    if ($app) { $app.Dispose() }
  }
  return
}

$root = Split-Path -Parent $PSScriptRoot
$env:PRODUCT_STAGE_NAME = $StageName
$stage = Join-Path (Join-Path $root '.build') $StageName
$desktop = Join-Path $stage 'dsh-plugin-desktop'

if ($Sandbox -and $RealData) {
  Write-Host 'dev-desktop: -Sandbox 与 -RealData 互斥。' -ForegroundColor Red
  exit 1
}

function Test-InstalledAppRunning {
  return $null -ne (Get-Process TokensCowork -ErrorAction SilentlyContinue)
}

# 本脚本上一轮留下的实例。dev 走 node lib\bin.js 起 Electron，进程名是 electron
# 而非 TokensCowork，上面那个检查看不见它；可它占着同一份 userData，单实例锁会让
# 本次启动静默退出——症状就是「打印了 ==> 启动，却没有窗口」。
# 按可执行文件路径认领：只有 staging 里的 electron 才算我们自己的。
function Get-StageAppProcess {
  $prefix = "$stage\"
  return @(
    Get-CimInstance Win32_Process -Filter "Name='electron.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) } |
      ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }
  )
}

# 先请求正常关闭，让应用走自己的退出流程把会话与配置落盘，超时才强杀。
# 「关闭即收进托盘」的窗口不会因此退出，只能等到超时，所以超时不能给太短。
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

# 清掉会抢占同一份 userData 的进程；返回 $false 表示仍被占用，由调用方收尾并退出。
# 自家 staging 实例直接关掉——那是上一轮验证的残留，没有保留价值。已装应用则可能
# 正开着用户真实的工作，默认只提示，要脚本代劳得显式 -Force。
function Clear-ConflictingApp {
  $stale = Get-StageAppProcess
  if ($stale.Count -gt 0) {
    Write-Host "==> 关闭上一轮 dev 实例（PID $($stale.Id -join ', ')）" -ForegroundColor Cyan
    Stop-AppProcess $stale
  }
  # 沙箱与已装应用数据隔离、可以共存，不必管它。
  if ($Sandbox -or -not (Test-InstalledAppRunning)) { return $true }
  if ($Force) {
    $installed = @(Get-Process TokensCowork -ErrorAction SilentlyContinue)
    Write-Host "==> -Force：关闭已安装的 TokensCowork（PID $($installed.Id -join ', ')）" -ForegroundColor Yellow
    Stop-AppProcess $installed
    if (-not (Test-InstalledAppRunning)) { return $true }
    Write-Host 'dev-desktop: 已安装的 TokensCowork 未能退出，请手动关闭（含托盘）。' -ForegroundColor Red
    return $false
  }
  Write-Host 'dev-desktop: 请先完全退出已安装的 TokensCowork（含托盘）—— 真实数据模式与它共用数据目录。' -ForegroundColor Red
  Write-Host '            让脚本代为关闭：-Force；只验功能、不碰真实数据：-Sandbox' -ForegroundColor Yellow
  return $false
}

function Invoke-Step {
  param([string]$Label, [string]$Dir, [string]$Cmd)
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

# 本地先同步派生清单；内容未变时不更新时间戳，避免触发重复装配。
Invoke-Step '同步产品生成清单' $root 'node scripts\generate-market-catalog.mjs'

# 与 CI 共用版本、Git pin、插件身份及生成清单校验。
# 开发核对实际检出的提交，允许外层 Git 指针未暂存；CI 仍严格核对索引与洁净性。
# 必须先校验，再关闭开发实例或改写 staging；失败时保留当前运行现场。
Invoke-Step '验证产品输入（复用 CI 检查）' $root 'node build\pipeline\repo-layout-verify.mjs --working-tree'

# 先拦一道，避免等装配/构建跑完数分钟后才发现被占用；启动前还会再查一次。
if (-not (Clear-ConflictingApp)) { exit 1 }

function Get-NewestWriteTimeUtc {
  param([System.IO.FileInfo[]]$Files)
  $latest = [DateTime]::MinValue
  foreach ($file in $Files) {
    if ($file.LastWriteTimeUtc -gt $latest) { $latest = $file.LastWriteTimeUtc }
  }
  return $latest
}

# 产品装配输入只要比 staging 主进程源码新，就需要重新生成 staging。
# README 等说明文件不参与装配，避免纯文档修改触发数分钟的依赖安装。
$prepareProbe = Join-Path $desktop 'src\main.ts'
$prepareInputs = @(
  Get-Item (Join-Path $root 'product.json')
  Get-Item (Join-Path $root 'market\server\source.json')
  Get-Item (Join-Path $root 'market\server\source.config.json')
  Get-ChildItem (Join-Path $root 'build\pipeline'), (Join-Path $root 'build\modules') -Recurse -File |
    Where-Object { $_.Extension -ne '.md' -and $_.Name -ne 'review.json' -and $_.Name -notlike '*.test.mjs' }
)
$autoPrepare = -not (Test-Path $prepareProbe)
if (-not $autoPrepare) {
  $autoPrepare = (Get-NewestWriteTimeUtc $prepareInputs) -gt
    (Get-Item $prepareProbe).LastWriteTimeUtc
}
if (-not $Prepare -and $autoPrepare) {
  Write-Host '==> 检测到产品装配输入已变化，自动重新装配' -ForegroundColor Cyan
  $Prepare = $true
}

if ($Prepare) {
  Invoke-Step '拉取插件产物' $root 'node build\pipeline\plugin-artifacts-fetch.mjs'
  Invoke-Step '装配 staging（应用 overlay）' $root 'node build\pipeline\staging-prepare.mjs'
  Invoke-Step '安装依赖（约 5 分钟）' $stage 'corepack yarn install --immutable'
}

if (-not (Test-Path (Join-Path $stage 'node_modules'))) {
  Invoke-Step '安装依赖（首次，约 5 分钟）' $stage 'corepack yarn install --immutable'
}

Invoke-Step '应用并验证运行时兼容修正' $root 'node build\pipeline\staging-runtime-patch.mjs'

# prepare 只负责源码覆盖和插件装配；正式品牌与 Logo 需要在依赖安装后注入。
# 仅在刚完成 prepare 或 staging 仍是上游品牌时执行，避免每次启动重复改写。
# Windows PowerShell 5.1 默认按系统 ANSI 编码读取无 BOM 文件，JSON 必须显式使用 UTF-8。
$productName = (Get-Content -LiteralPath (Join-Path $root 'product.json') -Raw -Encoding UTF8 |
  ConvertFrom-Json).product.name
$desktopPackagePath = Join-Path $desktop 'package.json'
$configureNeeded = $Prepare
if (-not $configureNeeded) {
  if (-not (Test-Path $desktopPackagePath)) {
    $configureNeeded = $true
  } else {
    $stagedProductName = (Get-Content -LiteralPath $desktopPackagePath -Raw -Encoding UTF8 |
      ConvertFrom-Json).build.productName
    $configureNeeded = $stagedProductName -ne $productName
  }
}
if ($configureNeeded) {
  Invoke-Step '注入产品品牌与 Logo' $root 'node build\pipeline\staging-product-configure.mjs'
  $Build = $true
}

# 默认直接启动；产物缺失、源码较新、刚 prepare 过或显式 -Build 时才构建。
# 开发构建只做运行时产物（tsdown/vite），跳过发布用的 tsc 类型声明导出。
$requiredOutputs = @(
  (Join-Path $stage 'dsh-community-market\lib\client.js')
  (Join-Path $stage 'dsh-community-market\lib\index.js')
  (Join-Path $desktop 'lib\bin.js')
  (Join-Path $desktop 'lib\main.js')
  (Join-Path $desktop 'lib\client.js')
  (Join-Path $desktop 'lib\native-ui\profile-selector.html')
  (Join-Path $desktop 'build\app-icon.ico')
  (Join-Path $desktop 'build\app-icon-mac.png')
  (Join-Path $desktop 'build\app-icon.icns')
  (Join-Path $desktop 'build\tray-icon-blue.png')
)
$outputsMissing = $requiredOutputs.Where({ -not (Test-Path $_) }).Count -gt 0
$buildInputsChanged = $false
if (-not $outputsMissing) {
  $buildInputs = @(
    Get-ChildItem (Join-Path $stage 'dsh-community-market\src') -Recurse -File
    Get-ChildItem (Join-Path $desktop 'src') -Recurse -File
    Get-ChildItem (Join-Path $desktop 'product-plugins') -Recurse -File
    Get-ChildItem (Join-Path $desktop 'scripts') -File
    Get-Item (Join-Path $stage 'dsh-community-market\package.json')
    Get-Item (Join-Path $stage 'dsh-community-market\tsdown.config.ts')
    Get-Item (Join-Path $desktop 'package.json')
    Get-Item (Join-Path $desktop 'tsdown.config.ts')
    Get-Item (Join-Path $desktop 'vite.client.config.ts')
    Get-Item (Join-Path $desktop 'vite.native-ui.config.ts')
  )
  $oldestOutput = $requiredOutputs |
    ForEach-Object { Get-Item $_ } |
    Sort-Object LastWriteTimeUtc |
    Select-Object -First 1
  $buildInputsChanged = (Get-NewestWriteTimeUtc $buildInputs) -gt $oldestOutput.LastWriteTimeUtc
}
if (-not $Build -and -not $Prepare -and $buildInputsChanged) {
  Write-Host '==> 检测到 staging 源码已变化，自动重新构建' -ForegroundColor Cyan
  $Build = $true
}
if ($Build -or $Prepare -or $outputsMissing) {
  Invoke-Step '编译并适配产品插件' $root 'node build\pipeline\staging-plugins-compile.mjs'
  Invoke-Step '生成市场契约类型' $stage 'corepack yarn workspace dsh-community-market run generate:types'
  Invoke-Step '构建市场插件（宿主+客户端）' $stage 'corepack yarn workspace dsh-community-market run build'
  if (-not $configureNeeded) {
    Invoke-Step '生成产品图标' $stage 'corepack yarn workspace dsh-plugin-desktop exec node scripts/generate-product-icons.mjs'
  }
  Invoke-Step '构建桌面主进程' $stage 'corepack yarn workspace dsh-plugin-desktop exec tsdown'
  Invoke-Step '构建桌面客户端插件' $stage 'corepack yarn workspace dsh-plugin-desktop exec vite build --config vite.client.config.ts'
  Invoke-Step '构建桌面原生界面' $stage 'corepack yarn workspace dsh-plugin-desktop exec vite build --config vite.native-ui.config.ts'
  $missingOutputs = @($requiredOutputs | Where-Object { -not (Test-Path -LiteralPath $_) })
  if ($missingOutputs.Count -gt 0) {
    throw "dev-desktop: 构建完成后仍缺少运行时产物：$($missingOutputs -join ', ')"
  }
}

$watchers = @()
if ($Watch) {
  Write-Host '==> 启动热加载 watcher（改代码自动重编，应用内 Ctrl+R 生效）' -ForegroundColor Cyan
  $watchSpecs = @(
    @{ Label = 'market-client'; Cmd = 'corepack yarn workspace dsh-community-market exec tsdown --watch' },
    @{ Label = 'desktop-main';  Cmd = 'corepack yarn workspace dsh-plugin-desktop exec tsdown --watch' },
    @{ Label = 'desktop-client'; Cmd = 'corepack yarn workspace dsh-plugin-desktop exec vite build --watch --config vite.client.config.ts' },
    @{ Label = 'desktop-ui';    Cmd = 'corepack yarn workspace dsh-plugin-desktop exec vite build --watch --config vite.native-ui.config.ts' }
  )
  foreach ($spec in $watchSpecs) {
    $watchers += Start-Process cmd -ArgumentList '/d', '/s', '/k', "title dev-watch:$($spec.Label) & $($spec.Cmd)" `
      -WorkingDirectory $stage -WindowStyle Hidden -PassThru
  }
}

if (-not $Sandbox) {
  # 沙箱分支会设三个变量；真实数据模式必须把它们全部显式复位，不能假设"没人设过"。
  # 若当前 shell 残留了上一次沙箱运行的值（例如在同一会话里直接调用过本脚本），
  # 只清其中一个就会出现 userData 走真实目录、DSH home 却仍在沙箱的错配。
  # APPDATA 直接问系统要真值，而不是信任可能已被改写的同名环境变量。
  Remove-Item Env:TOKENS_COWORK_DEV_APP_DATA -ErrorAction SilentlyContinue
  Remove-Item Env:DSH_HOME -ErrorAction SilentlyContinue
  $env:APPDATA = [Environment]::GetFolderPath('ApplicationData')
  Write-Host '==> 真实数据模式' -ForegroundColor Yellow
  Write-Host "    APPDATA  = $env:APPDATA" -ForegroundColor DarkGray
  Write-Host "    DSH home = $(Join-Path $HOME '.dsh')" -ForegroundColor DarkGray
} else {
  $sandboxName = if ($StageName -eq 'desktop') { 'dev-sandbox' } else { "dev-sandbox-$StageName" }
  $sandboxDirectory = Join-Path (Join-Path $root '.build') $sandboxName
  $sandboxAppData = Join-Path $sandboxDirectory 'AppData'
  $sandboxHome = Join-Path $sandboxDirectory 'home\.dsh'
  New-Item -ItemType Directory -Force $sandboxAppData | Out-Null
  New-Item -ItemType Directory -Force (Join-Path $sandboxAppData $productName) | Out-Null
  New-Item -ItemType Directory -Force $sandboxHome | Out-Null
  $env:APPDATA = $sandboxAppData
  $env:TOKENS_COWORK_DEV_APP_DATA = $sandboxAppData
  $env:DSH_HOME = $sandboxHome
  Write-Host "==> 沙箱模式：数据在 $sandboxDirectory（删掉该目录即彻底重置）" -ForegroundColor Cyan
}

# 插件测试放在启动前：失败即不启动，与发布构建的阻断规则一致。
$pluginTests = @()
if ($CheckPlugins) {
  # 速查用本次要启动的 Profile（沙箱或真实数据），与启动时宿主读的是同一份。
  $checkHome = if ($Sandbox) { $sandboxHome } else { Join-Path $HOME '.dsh' }
  $checkProfile = Join-Path (Join-Path $checkHome 'profiles') 'desktop'
  $pluginTests += @{ Label = '插件兼容速查'; Cmd = "node scripts\check-plugin-compatibility.mjs --profile `"$checkProfile`"" }
}
if ($TestPlugins) { $pluginTests += @{ Label = '内置插件自动化测试'; Cmd = 'node scripts\test-product-plugins.mjs' } }
if ($TestMarketPlugins) {
  $dshHome = if ($Sandbox) { $sandboxHome } else { Join-Path $HOME '.dsh' }
  $profileDir = Join-Path (Join-Path $dshHome 'profiles') 'desktop'
  if (Test-Path (Join-Path $profileDir 'package.json')) {
    $pluginTests += @{ Label = '市场插件自动化测试'; Cmd = "node scripts\test-market-plugins.mjs --profile `"$profileDir`"" }
  } else {
    Write-Host "==> 市场插件自动化测试：Profile 尚未创建（$profileDir），跳过" -ForegroundColor Yellow
  }
}
foreach ($pluginTest in $pluginTests) {
  Write-Host "==> $($pluginTest.Label)" -ForegroundColor Cyan
  Push-Location $root
  cmd /d /s /c $pluginTest.Cmd
  $code = $LASTEXITCODE
  Pop-Location
  if ($code -ne 0) {
    Write-Host "dev-desktop: $($pluginTest.Label)未通过（退出码 $code），不启动；报告见 .build\plugin-tests\" -ForegroundColor Red
    foreach ($w in $watchers) { try { Stop-Process -Id $w.Id -Force -ErrorAction Stop } catch {} }
    exit 1
  }
}

# 装配/构建要几分钟，其间用户完全可能又把应用打开；此时 userData 相同，Electron
# 单实例锁会让本次启动静默退出并把旧窗口拉到前台，看起来像“新代码没生效”。
if (-not (Clear-ConflictingApp)) {
  foreach ($w in $watchers) { try { Stop-Process -Id $w.Id -Force -ErrorAction Stop } catch {} }
  exit 1
}

Write-Host '==> 启动 TokensCowork（关闭应用即退出脚本）' -ForegroundColor Cyan
Push-Location $desktop
node lib\bin.js
Pop-Location

if ($watchers.Count -gt 0) {
  Write-Host '==> 停止热加载 watcher' -ForegroundColor Cyan
  foreach ($w in $watchers) {
    try { Stop-Process -Id $w.Id -Force -ErrorAction Stop } catch {}
  }
}
