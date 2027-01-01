#requires -Version 5.1
<#
简聊 v2027.1.2 一键校验 / 测试 / 编译 / 打包脚本（单版本：简聊）
用法：
  powershell -ExecutionPolicy Bypass -File .\build.ps1
  powershell -ExecutionPolicy Bypass -File .\build.ps1 -CheckOnly
  powershell -ExecutionPolicy Bypass -File .\build.ps1 -SkipTests -NoInstaller
  powershell -ExecutionPolicy Bypass -File .\build.ps1 -Android
#>
[CmdletBinding()]
param(
    [switch]$CheckOnly,
    [switch]$SkipTests,
    [switch]$NoInstaller,
    [switch]$Android,
    [string]$Stage = '',
    [string]$CargoTarget = '',
    [string]$Keystore = '',
    [string]$KeyAlias = 'jianliao',
    [string]$KeystorePass = ''
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $Root

# 默认在仓库内 .build\ 下做英文路径暂存与 cargo 目标目录，不依赖本机盘符，也不写 C 盘。
if ([string]::IsNullOrWhiteSpace($Stage)) { $Stage = Join-Path $Root '.build\stage' }
if ([string]::IsNullOrWhiteSpace($CargoTarget)) { $CargoTarget = Join-Path $Root '.build\target' }

function Fail([string]$Message) { Write-Host "[失败] $Message" -ForegroundColor Red; exit 1 }
function Info([string]$Message) { Write-Host "[简聊] $Message" -ForegroundColor Cyan }
function Step([string]$Message) { Write-Host ""; Write-Host "== $Message ==" -ForegroundColor White }

function Read-RootText([string]$RelativePath) {
    $full = Join-Path $Root $RelativePath
    if (-not (Test-Path -LiteralPath $full)) { Fail "缺少文件：$RelativePath" }
    return Get-Content -LiteralPath $full -Raw -Encoding UTF8
}

function Require-Tool([string]$Name, [string]$Hint) {
    $cmd = Get-Command $Name -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $cmd) { Fail "找不到 $Name。$Hint" }
    return $cmd.Source
}

# 可选：加载本机工具链环境。把 Rust / JDK / Android SDK-NDK / NSIS / MinGW 的路径集中写在
# 一个 env.ps1 里，用环境变量 JIANS_ENV 指向它即可；不设置就按系统 PATH 里已有的工具走。
if ($env:JIANS_ENV -and (Test-Path -LiteralPath $env:JIANS_ENV)) {
    . $env:JIANS_ENV | Out-Null
}

# ---------------- 1. 版本号与文件完整性检查 ----------------
Step '校验版本与必需文件'

$versionText = Read-RootText 'VERSION.txt'
$versionMatch = [regex]::Match($versionText, '(\d{4}\.\d+\.\d+)')
if (-not $versionMatch.Success) { Fail 'VERSION.txt 中找不到版本号（例如 2027.1.2）' }
$Version = $versionMatch.Groups[1].Value
Info "目标版本：$Version"

$versionChecks = @(
    @{ Path = 'src-tauri\tauri.conf.json'; Pattern = '"version"\s*:\s*"([^"]+)"' },
    @{ Path = 'src-tauri\Cargo.toml'; Pattern = '(?m)^\s*version\s*=\s*"([^"]+)"' },
    @{ Path = 'src-tauri\crates\core\Cargo.toml'; Pattern = '(?m)^\s*version\s*=\s*"([^"]+)"' },
    @{ Path = 'src-tauri\crates\cli\Cargo.toml'; Pattern = '(?m)^\s*version\s*=\s*"([^"]+)"' },
    @{ Path = 'package.json'; Pattern = '"version"\s*:\s*"([^"]+)"' },
    @{ Path = 'installer.nsi'; Pattern = '!define\s+APP_VERSION\s+"([^"]+)"' },
    @{ Path = 'src-tauri\gen\android\app\tauri.properties'; Pattern = 'tauri\.android\.versionName=([^\r\n]+)' }
)
foreach ($check in $versionChecks) {
    $text = Read-RootText $check.Path
    $match = [regex]::Match($text, $check.Pattern)
    if (-not $match.Success) { Fail "无法从 $($check.Path) 读取版本号" }
    if ($match.Groups[1].Value.Trim() -ne $Version) {
        Fail "版本号不一致：$($check.Path) = $($match.Groups[1].Value.Trim())，VERSION.txt = $Version"
    }
}
Info "版本号一致性检查通过（$($versionChecks.Count + 1) 处）"

$requiredFiles = @(
    'README.md', '编译指南.md', 'installer.nsi', 'frontend\build.mjs',
    'src\index.html', 'src\app.js', 'src\styles.css', 'src\theme-boot.js', 'src\doc-parser.js', 'src\fflate.min.js',
    'src-tauri\Cargo.toml', 'src-tauri\tauri.conf.json', 'src-tauri\src\main.rs',
    'src-tauri\icons\icon.ico', 'assets\app.ico', 'assets\app-icon.png',
    'src-tauri\gen\android\app\src\main\java\com\jianlian\chat\MainActivity.kt'
)
foreach ($f in $requiredFiles) {
    if (-not (Test-Path -LiteralPath (Join-Path $Root $f))) { Fail "缺少必需文件：$f" }
}
Info '必需文件齐全'
if ($CheckOnly) { Info '仅检查模式，结束'; exit 0 }

# ---------------- 2. 同步到英文暂存目录 ----------------
Step '同步源码到英文暂存目录'
$fullRoot = [IO.Path]::GetFullPath($Root).TrimEnd('\')
$fullStage = [IO.Path]::GetFullPath($Stage).TrimEnd('\')
$stageIsRoot = ($fullStage -ieq $fullRoot)
if (-not $stageIsRoot) {
    if ($fullStage -match '[^\x00-\x7F]') { Fail "暂存目录不能含中文：$Stage" }
    # 用目录名排除，避免中文源路径与英文暂存路径不一致时把暂存目录里的 Gradle 缓存清掉
    $exclude = @('target', 'node_modules', '.gradle', '.tauri', 'build', 'dist', '.tmp', '.build')
    $roboArgs = @($fullRoot, $fullStage, '/E', '/NFL', '/NDL', '/NJH', '/NP', '/XD') + $exclude
    & robocopy @roboArgs | Out-Null
    if ($LASTEXITCODE -ge 8) { Fail "robocopy 同步失败（退出码 $LASTEXITCODE）" }
    Info "源码已同步到 $Stage"
} else {
    Info '当前就在暂存目录，跳过复制'
}
$StageSrc = Join-Path $Stage 'src-tauri'

# ---------------- 2b. 统一发行配置（单版本「简聊」） ----------------
# 原「基础版 / 陪伴版」双版本已合并，现在只有一个功能型「简聊」：
# 陪伴人格、长期记忆、看板娘壁纸与立绘均已从源码移除（只保留 8 套纯色主题 + token 计数等功能）。
# identifier / applicationId 统一用 com.jianlian.chat：桌面安装目录与 WebView 数据目录、安卓包名都回到旧基础版的位置，
# 可直接覆盖升级旧基础版；旧「简聊·陪伴」安装目录另行卸载清理。
$AppName = '简聊'
$AppIdentifier = 'com.jianlian.chat'
$AppSuffix = ''

Step "统一发行配置：$AppName"
$utf8 = [Text.UTF8Encoding]::new($false)

$confPath = Join-Path $Stage 'src-tauri\tauri.conf.json'
$conf = Get-Content -LiteralPath $confPath -Raw -Encoding UTF8
$conf = [regex]::Replace($conf, '"productName"\s*:\s*"[^"]*"', ('"productName": "' + $AppName + '"'))
$conf = [regex]::Replace($conf, '"identifier"\s*:\s*"[^"]*"', ('"identifier": "' + $AppIdentifier + '"'))
$conf = [regex]::Replace($conf, '"title"\s*:\s*"[^"]*"', ('"title": "' + $AppName + ' · AI 对话助手"'))
[IO.File]::WriteAllText($confPath, $conf, $utf8)

$nsiPath = Join-Path $Stage 'installer.nsi'
$nsi = Get-Content -LiteralPath $nsiPath -Raw -Encoding UTF8
$nsi = [regex]::Replace($nsi, '!define\s+APP_NAME\s+"[^"]*"', ('!define APP_NAME "' + $AppName + '"'))
$nsi = [regex]::Replace($nsi, 'OutFile\s+"[^"]*"', ('OutFile "' + $AppName + '-安装包.exe"'))
# 卸载时清理的 WebView 缓存目录跟着 identifier 走
$nsi = [regex]::Replace($nsi, 'RMDir /r "\$LOCALAPPDATA\\[^"]*"', ('RMDir /r "$LOCALAPPDATA\' + $AppIdentifier + '"'))
[IO.File]::WriteAllText($nsiPath, $nsi, $utf8)
# 清掉旧双版本时代留在暂存目录里的 profile.js（单版本不再加载它）
$staleProfile = Join-Path $Stage 'src\profile.js'
if (Test-Path -LiteralPath $staleProfile) { Remove-Item -LiteralPath $staleProfile -Force }

# Rust 侧靠它识别"这是哪个发行版的窗口"，写进编译期常量
$env:JL_APP_NAME = $AppName
Info "暂存目录已改写：$AppName / $AppIdentifier"

# ---------------- 3. Rust 测试 ----------------
if (-not $SkipTests) {
    Step '运行 Rust 测试'
    $cargo = Require-Tool 'cargo' '请安装 Rust 工具链。'
    $env:CARGO_TARGET_DIR = $CargoTarget
    & $cargo test --manifest-path (Join-Path $StageSrc 'Cargo.toml') -p jianlian-core --target x86_64-pc-windows-gnu
    if ($LASTEXITCODE -ne 0) { Fail '核心库测试失败' }
    & $cargo test --manifest-path (Join-Path $StageSrc 'Cargo.toml') -p jianlian --lib --target x86_64-pc-windows-gnu
    if ($LASTEXITCODE -ne 0) { Fail '桌面壳层测试失败' }
    Info 'Rust 测试通过（核心库 + 桌面壳层）'
} else {
    Info '已跳过 Rust 测试'
}

# ---------------- 4. 编译 Windows release ----------------
Step '编译 Windows release'
$cargo = Require-Tool 'cargo' '请安装 Rust 工具链。'
$env:CARGO_TARGET_DIR = $CargoTarget
if (-not $env:CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER) {
    $env:CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER = (Require-Tool 'x86_64-w64-mingw32-gcc' '请把 MinGW-w64 加入 PATH。')
}
& $cargo build --release --manifest-path (Join-Path $StageSrc 'Cargo.toml') --target x86_64-pc-windows-gnu
if ($LASTEXITCODE -ne 0) { Fail 'Rust release 编译失败' }

$relDir = Join-Path $CargoTarget 'x86_64-pc-windows-gnu\release'
$exePath = Join-Path $relDir 'jianlian.exe'
if (-not (Test-Path -LiteralPath $exePath)) { Fail "未找到编译产物：$exePath" }

# ---------------- 4b. 编译命令行版（CLI） ----------------
Step '编译命令行版'
& $cargo build --release --manifest-path (Join-Path $StageSrc 'Cargo.toml') -p jianlian-cli --target x86_64-pc-windows-gnu
if ($LASTEXITCODE -ne 0) { Fail 'CLI release 编译失败' }
$cliExePath = Join-Path $relDir 'jianlian-cli.exe'
if (-not (Test-Path -LiteralPath $cliExePath)) { Fail "未找到 CLI 编译产物：$cliExePath" }

# ---------------- 5. 整理绿色版 ----------------
Step '整理绿色版'
$distDir = Join-Path $Root 'dist'
$portableDir = Join-Path $distDir '绿色版'
if (Test-Path -LiteralPath $portableDir) { Remove-Item -LiteralPath $portableDir -Recurse -Force }
New-Item -ItemType Directory -Path $portableDir -Force | Out-Null
Copy-Item -LiteralPath $exePath -Destination (Join-Path $portableDir ($AppName + '.exe')) -Force
$dllPath = Join-Path $relDir 'WebView2Loader.dll'
$hasDll = Test-Path -LiteralPath $dllPath
if ($hasDll) { Copy-Item -LiteralPath $dllPath -Destination (Join-Path $portableDir 'WebView2Loader.dll') -Force }
$portableZip = Join-Path $distDir "简聊_v${Version}${AppSuffix}_绿色版.zip"
if (Test-Path -LiteralPath $portableZip) { Remove-Item -LiteralPath $portableZip -Force }
Compress-Archive -Path (Join-Path $portableDir '*') -DestinationPath $portableZip -CompressionLevel Optimal
Info "绿色版：$portableZip"

$cliZip = Join-Path $distDir "JianliaoCLI_v${Version}_Windows_x64.zip"
if (Test-Path -LiteralPath $cliZip) { Remove-Item -LiteralPath $cliZip -Force }
Compress-Archive -Path $cliExePath -DestinationPath $cliZip -CompressionLevel Optimal
Info "命令行版：$cliZip"

# ---------------- 6. 生成 Windows 安装包 ----------------
if (-not $NoInstaller) {
    Step '生成 Windows 安装包'
    $makensis = Require-Tool 'makensis' '请安装 NSIS 3 并把 makensis.exe 加入 PATH。'
    # installer.nsi 固定从 src-tauri\target\x86_64-pc-windows-gnu\release 取文件，这里补齐到暂存目录
    $nsiRel = Join-Path $Stage 'src-tauri\target\x86_64-pc-windows-gnu\release'
    New-Item -ItemType Directory -Path $nsiRel -Force | Out-Null
    Copy-Item -LiteralPath $exePath -Destination (Join-Path $nsiRel 'jianlian.exe') -Force
    if ($hasDll) { Copy-Item -LiteralPath $dllPath -Destination (Join-Path $nsiRel 'WebView2Loader.dll') -Force }
    Push-Location -LiteralPath $Stage
    try {
        & $makensis '/INPUTCHARSET' 'UTF8' 'installer.nsi'
        if ($LASTEXITCODE -ne 0) { Fail 'makensis 生成安装包失败' }
    } finally {
        Pop-Location
    }
    $builtInstaller = Join-Path $Stage ($AppName + '-安装包.exe')
    if (-not (Test-Path -LiteralPath $builtInstaller)) { Fail "未找到生成的安装包：$builtInstaller" }
    $installerOut = Join-Path $distDir "简聊_v${Version}${AppSuffix}_安装包.exe"
    Copy-Item -LiteralPath $builtInstaller -Destination $installerOut -Force
    Info "安装包：$installerOut"
} else {
    Info '已跳过安装包'
}

# ---------------- 7. 可选：安卓 APK ----------------
if ($Android) {
    Step '编译安卓 arm64 APK'
    $tauriCli = Require-Tool 'cargo-tauri' '请安装 Tauri CLI（cargo tauri）。'
    Remove-Item Env:CARGO_TARGET_DIR -ErrorAction SilentlyContinue

    # 7a. 安卓工程固定使用 com.jianlian.chat / 简聊，与旧基础版同包名可直接覆盖安装
    $androidAppDir = Join-Path $Stage 'src-tauri\gen\android\app'
    $appGradlePath = Join-Path $androidAppDir 'build.gradle.kts'
    if (-not (Test-Path -LiteralPath $appGradlePath)) {
        # 源码树里的 gen/android 只有骨架（没有 build.gradle.kts / tauri.settings.gradle），
        # 这些 Gradle 工程文件由 Tauri CLI 生成：先 init 再改写包名，否则下面 Get-Content 必失败
        Info '未找到安卓 build.gradle.kts，先执行 cargo tauri android init 生成 Gradle 工程…'
        Push-Location -LiteralPath $Stage
        try {
            $cargoCli = Require-Tool 'cargo' '请安装 Rust 工具链（cargo tauri）。'
            & $cargoCli tauri android init
            if ($LASTEXITCODE -ne 0) { Fail 'cargo tauri android init 失败' }
        } finally {
            Pop-Location
        }
        if (-not (Test-Path -LiteralPath $appGradlePath)) { Fail 'cargo tauri android init 未生成 build.gradle.kts' }
    }
    $appGradle = Get-Content -LiteralPath $appGradlePath -Raw -Encoding UTF8
    $appGradle = [regex]::Replace($appGradle, 'namespace\s*=\s*"[^"]*"', ('namespace = "' + $AppIdentifier + '"'))
    $appGradle = [regex]::Replace($appGradle, 'applicationId\s*=\s*"[^"]*"', ('applicationId = "' + $AppIdentifier + '"'))
    [IO.File]::WriteAllText($appGradlePath, $appGradle, $utf8)

    # 清掉旧陪伴版构建留在暂存目录的 companion 包目录；源码本身始终是 com.jianlian.chat 原始布局
    $javaChatDir = Join-Path $androidAppDir 'src\main\java\com\jianlian\chat'
    $companionKtDir = Join-Path $javaChatDir 'companion'
    if (Test-Path -LiteralPath $companionKtDir) { Remove-Item -LiteralPath $companionKtDir -Recurse -Force }

    $stringsXmlPath = Join-Path $androidAppDir 'src\main\res\values\strings.xml'
    $stringsXml = Get-Content -LiteralPath $stringsXmlPath -Raw -Encoding UTF8
    # Android 的 strings.xml 里值本身不需要再套一层双引号（套了会原样显示引号）
    $stringsXml = [regex]::Replace($stringsXml, '<string name="app_name">[^<]*</string>', ('<string name="app_name">' + $AppName + '</string>'))
    $stringsXml = [regex]::Replace($stringsXml, '<string name="main_activity_title">[^<]*</string>', ('<string name="main_activity_title">' + $AppName + '</string>'))
    [IO.File]::WriteAllText($stringsXmlPath, $stringsXml, $utf8)
    Info "安卓工程已改写：applicationId=$AppIdentifier / 应用名=$AppName"
    $settingsPath = Join-Path $Stage 'src-tauri\gen\android\tauri.settings.gradle'
    if (Test-Path -LiteralPath $settingsPath) {
        $settings = Get-Content -LiteralPath $settingsPath -Raw -Encoding UTF8
        $cargoHome = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $env:USERPROFILE '.cargo' }
        $regRoot = Join-Path $cargoHome 'registry\src'
        $tauriDir = Get-ChildItem -Path $regRoot -Directory -ErrorAction SilentlyContinue | ForEach-Object { Join-Path $_.FullName 'tauri-2.13.1\mobile\android' } | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
        $openerDir = Get-ChildItem -Path $regRoot -Directory -ErrorAction SilentlyContinue | ForEach-Object { Get-ChildItem -Path $_.FullName -Directory -Filter 'tauri-plugin-opener-*' -ErrorAction SilentlyContinue } | ForEach-Object { Join-Path $_.FullName 'android' } | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
        if ($tauriDir) {
            $settings = [regex]::Replace($settings, "new File\(""[^""]*tauri-2\.13\.1[^""]*""\)", ('new File("' + $tauriDir.Replace('\', '\\') + '")'))
        }
        if ($openerDir) {
            $settings = [regex]::Replace($settings, "new File\(""[^""]*tauri-plugin-opener[^""]*""\)", ('new File("' + $openerDir.Replace('\', '\\') + '")'))
        }
        [IO.File]::WriteAllText($settingsPath, $settings, [Text.UTF8Encoding]::new($false))
    }
    # 日志文件名带时间戳：Gradle 守护进程会继承上一次的日志文件句柄，固定文件名会被锁住，
    # 下一次 cmd 的 "> 日志" 重定向会因共享冲突直接失败（退出码 1、日志还是旧的）。
    $androidLog = Join-Path $Stage ('android-build-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.log')
    # 用 .NET Process 直接拉起 cmd 并等它退出，输出由 cmd 重定向到文件：
    # Gradle 守护进程会继承标准输出管道，若用 PowerShell 的 & 调用 native 命令并重定向输出，
    # PowerShell 会一直等管道 EOF（APK 其实已生成但脚本卡死，只剩守护进程攥着管道不放）。
    $psi = [System.Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = 'cmd.exe'
    $psi.Arguments = '/d /c "cargo tauri android build --apk --target aarch64 --ci > ' + $androidLog + ' 2>&1"'
    $psi.WorkingDirectory = $Stage
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $proc = [System.Diagnostics.Process]::Start($psi)
    $proc.WaitForExit()
    $androidCode = $proc.ExitCode
    if ($androidCode -ne 0) {
        if (Test-Path -LiteralPath $androidLog) { Get-Content -LiteralPath $androidLog -Tail 40 -Encoding UTF8 | ForEach-Object { Write-Host $_ } }
        Fail '安卓 APK 编译失败'
    }
    Info '安卓 APK 已生成在 src-tauri\gen\android\app\build\outputs\apk\ 下'

    # 7b. 签名并落到 dist（别名/密码由发布者自行保管的签名材料提供）
    $unsignedApk = Join-Path $Stage 'src-tauri\gen\android\app\build\outputs\apk\universal\release\app-universal-release-unsigned.apk'
    if (-not (Test-Path -LiteralPath $unsignedApk)) { Fail "未找到未签名 APK：$unsignedApk" }
    $apksigner = $null
    if ($env:ANDROID_HOME) {
        $apksigner = Get-ChildItem -Path (Join-Path $env:ANDROID_HOME 'build-tools') -Recurse -Filter 'apksigner.bat' -ErrorAction SilentlyContinue |
            Sort-Object FullName | Select-Object -Last 1 | ForEach-Object { $_.FullName }
    }
    if (-not $apksigner) { Fail '找不到 apksigner.bat，请确认 Android SDK build-tools 已安装' }
    # 签名密钥与口令不入库：用 -Keystore/-KeystorePass 传入，或走环境变量 JIANLIAO_KEYSTORE / JIANLIAO_KSPASS。
    $keystorePath = if ($Keystore) { $Keystore } elseif ($env:JIANLIAO_KEYSTORE) { $env:JIANLIAO_KEYSTORE } else { '' }
    if (-not $keystorePath -or -not (Test-Path -LiteralPath $keystorePath)) {
        Fail '未提供安卓签名密钥：请用 -Keystore 指定 .jks 文件，或设置环境变量 JIANLIAO_KEYSTORE'
    }
    $ksPass = if ($KeystorePass) { $KeystorePass } elseif ($env:JIANLIAO_KSPASS) { $env:JIANLIAO_KSPASS } else { '' }
    if (-not $ksPass) { Fail '未提供签名口令：请用 -KeystorePass 传入，或设置环境变量 JIANLIAO_KSPASS' }
    $signedApk = Join-Path $distDir "简聊_v${Version}${AppSuffix}_安卓版.apk"
    if (Test-Path -LiteralPath $signedApk) { Remove-Item -LiteralPath $signedApk -Force }
    & $apksigner sign --ks $keystorePath --ks-key-alias $KeyAlias --ks-pass "pass:$ksPass" --key-pass "pass:$ksPass" --v4-signing-enabled false --out $signedApk $unsignedApk
    if ($LASTEXITCODE -ne 0) { Fail 'APK 签名失败' }
    & $apksigner verify --print-certs $signedApk | Out-Null
    if ($LASTEXITCODE -ne 0) { Fail 'APK 签名校验失败' }
    Info "安卓安装包：$signedApk"
}

Step '完成'
Info "输出目录：$distDir"
