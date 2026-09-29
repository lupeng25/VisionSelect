param(
    [ValidateSet('init', 'dev', 'build')][string]$Action = 'build',
    [switch]$Release
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
Set-Location -LiteralPath $projectRoot
# 优先采用调用者的环境；本地工具不写入系统 PATH。
if (-not $env:JAVA_HOME) {
    $localJava = Get-ChildItem -LiteralPath "$projectRoot/.deps/android/java" -Directory -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($localJava) { $env:JAVA_HOME = $localJava.FullName }
}
if (-not $env:ANDROID_HOME) { $env:ANDROID_HOME = "$projectRoot/.deps/android/sdk" }
if (-not $env:NDK_HOME) {
    $localNdk = Get-ChildItem -LiteralPath "$env:ANDROID_HOME/ndk" -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1
    if ($localNdk) { $env:NDK_HOME = $localNdk.FullName }
}
if (-not (Test-Path "$env:JAVA_HOME/bin/java.exe")) { throw '缺少 Java，请设置 JAVA_HOME 或安装到 .deps/android/java。' }
if (-not (Test-Path "$env:ANDROID_HOME/platform-tools/adb.exe")) { throw '缺少 Android SDK Platform-Tools，请设置 ANDROID_HOME。' }
if (-not (Test-Path "$env:NDK_HOME/toolchains/llvm")) { throw '缺少 Android NDK，请设置 NDK_HOME。' }
$env:PATH = "$env:JAVA_HOME/bin;$env:ANDROID_HOME/platform-tools;$env:PATH"
# Windows 的短文件名 TEMP 路径可能使 Java 的本地套接字连接失败。
# 使用本项目目录，不修改用户的全局临时目录设置。
$javaTemporaryDirectory = Join-Path $projectRoot '.deps/android/tmp'
New-Item -ItemType Directory -Force $javaTemporaryDirectory | Out-Null
$env:TEMP = $javaTemporaryDirectory
$env:TMP = $javaTemporaryDirectory
if (-not $env:JAVA_TOOL_OPTIONS) {
    $env:JAVA_TOOL_OPTIONS = "`"-Djdk.net.unixdomain.tmpdir=$javaTemporaryDirectory`""
}
# 工作区含多个 Rust 包，显式让生成的 JNI 库与 Android 加载名称一致。
$env:CARGO_TARGET_DIR = "$projectRoot/target"
if ($Action -eq 'init' -and (Test-Path "$projectRoot/src-tauri/gen/android/app/build.gradle.kts")) {
    Write-Output '安卓工程已存在，保留已有平台适配；可直接运行 npm run android:build。'
    exit 0
}
$arguments = @('android', $Action)
if ($Action -eq 'init') { $arguments += '--skip-targets-install' }
if ($Action -eq 'build') {
    $arguments += @('--target', 'aarch64', '--apk')
    if (-not $Release) { $arguments += '--debug' }
}
& "$projectRoot/node_modules/.bin/tauri.cmd" @arguments
if ($LASTEXITCODE -ne 0) { throw "安卓 $Action 失败，退出码 $LASTEXITCODE。" }
