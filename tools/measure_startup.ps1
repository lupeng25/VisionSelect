#requires -Version 7.2
# 每个样本用全新目录启动一次，再保留该目录启动一次。测试完成后只清理本次生成的目录。
param(
    [Parameter(Mandatory)][string]$Executable,
    [string]$Baseline,
    [ValidateRange(1, 100)][int]$Runs = 3,
    [ValidateRange(0, 32)][int]$CpuCount = 0,
    [string]$DatabaseRoot = $env:APPDATA,
    [string]$WebRoot = $env:LOCALAPPDATA
)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class VisionSelectStartupProbe {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string name, string title);
    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")]
    static extern bool IsWindowVisible(IntPtr hwnd);
    public static IntPtr FindOwned(uint pid, string windowClass) {
        IntPtr w = IntPtr.Zero;
        while ((w = FindWindowEx(IntPtr.Zero, w, windowClass, null)) != IntPtr.Zero) {
            uint owner;
            GetWindowThreadProcessId(w, out owner);
            if (owner == pid && IsWindowVisible(w)) return w;
        }
        return IntPtr.Zero;
    }
    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
}
'@

# Process.MainWindowHandle 偶尔返回 Tao 的无标题事件窗口。
function Get-WorkbenchHandle {
    [VisionSelectStartupProbe]::FindOwned($ownedProcess.Id, "Tauri Window")
}

function Find-Control([string]$Name, [System.Windows.Automation.ControlType]$Type) {
    $ownedProcess.Refresh()
    $handle = Get-WorkbenchHandle
    if ($ownedProcess.HasExited -or $handle -eq [IntPtr]::Zero) { return $null }
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
    if ($null -eq $root) { return $null }
    $nameCondition = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::NameProperty, $Name)
    if ($null -ne $Type) {
        $typeCondition = [System.Windows.Automation.PropertyCondition]::new(
            [System.Windows.Automation.AutomationElement]::ControlTypeProperty, $Type)
        $condition = [System.Windows.Automation.AndCondition]::new($nameCondition, $typeCondition)
    } else { $condition = $nameCondition }
    $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
}

function Request-Close {
    $ownedProcess.Refresh()
    if (-not [VisionSelectStartupProbe]::PostMessage(
        (Get-WorkbenchHandle), 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)) {
        throw "向本次验证窗口发送关闭请求失败"
    }
}



function Measure-OneLaunch([string]$Path, [string]$Version, [int]$Sample, [bool]$Repeat) {
    $watch = [Diagnostics.Stopwatch]::StartNew()
    try {
        if ($CpuCount) { $hostProcess.ProcessorAffinity = [IntPtr]$mask }
        $ownedProcess = Start-Process -FilePath $Path -WindowStyle Hidden -PassThru
    } finally {
        if ($CpuCount) { $hostProcess.ProcessorAffinity = $originalMask }
    }
    $splash = $null
    $main = $null
    $editable = $null
    $checks = $null
    try {
        $actual = $ownedProcess.ProcessorAffinity.ToInt64()
        if ($CpuCount -and $actual -ne $mask) { throw "进程未继承 CPU 限制" }
        while ($watch.ElapsedMilliseconds -lt 45000) {
            $ownedProcess.Refresh()
            if ($ownedProcess.HasExited) { throw "窗口提前退出" }
            if (!$splash -and [VisionSelectStartupProbe]::FindOwned($ownedProcess.Id, "VisionSelectStartup") -ne [IntPtr]::Zero) {
                $splash = $watch.ElapsedMilliseconds
            }
            if ((Get-WorkbenchHandle) -ne [IntPtr]::Zero) {
                if (!$main) { $main = $watch.ElapsedMilliseconds }
                if (!$editable -and (Find-Control "方案名称" ([System.Windows.Automation.ControlType]::Edit))) {
                    $editable = $watch.ElapsedMilliseconds
                }
                if ($editable -and (Find-Control "14 项需要确认" $null)) {
                    $checks = $watch.ElapsedMilliseconds
                    break
                }
            }
            Start-Sleep -Milliseconds 25
        }
        if (!$checks) { throw "未检测到默认方案的校核结果" }
        Request-Close
        if (!$ownedProcess.WaitForExit(8000)) { throw "测试窗口未正常退出" }
        [pscustomobject]@{
            version = $Version
            sample = $Sample
            repeat = $Repeat
            cpuMask = $actual
            splash = $splash
            main = $main
            editable = $editable
            checks = $checks
        } | ConvertTo-Json -Compress
    } finally {
        if (!$ownedProcess.HasExited) { Stop-Process -Id $ownedProcess.Id }
        $ownedProcess.Dispose()
    }
    Start-Sleep -Milliseconds 850
}

$paths = @{after = (Resolve-Path -LiteralPath $Executable).Path}
if ($Baseline) { $paths.before = (Resolve-Path -LiteralPath $Baseline).Path }
$hostProcess = [Diagnostics.Process]::GetCurrentProcess()
$originalMask = $hostProcess.ProcessorAffinity
$mask = (1L -shl $CpuCount) - 1
if (($mask -band $originalMask.ToInt64()) -ne $mask) { throw "可用逻辑处理器不足" }
$previousData = $env:VISIONSELECT_DATA_DIR
$previousProfile = $env:WEBVIEW2_USER_DATA_FOLDER
$previousArguments = $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
$roots = @((Resolve-Path -LiteralPath $DatabaseRoot).Path, (Resolve-Path -LiteralPath $WebRoot).Path)
$prefix = "visionselect-test-" + [guid]::NewGuid().ToString("N")
$folders = @()
try {
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $null
    foreach ($i in 0..1) {
        $folder = Join-Path $roots[$i] "$prefix-$i"
        $folders += (New-Item -Path $folder -ItemType Directory).FullName
    }
    for ($sample = 1; $sample -le $Runs; $sample++) {
        $order = if ($sample % 2) { "before", "after" } else { "after", "before" }
        foreach ($version in $order) {
            if (!$paths.ContainsKey($version)) { continue }
            $env:VISIONSELECT_DATA_DIR = Join-Path $folders[0] "$version-$sample"
            $env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $folders[1] "$version-$sample"
            [IO.Directory]::CreateDirectory($env:VISIONSELECT_DATA_DIR) | Out-Null
            [IO.Directory]::CreateDirectory($env:WEBVIEW2_USER_DATA_FOLDER) | Out-Null
            Measure-OneLaunch $paths[$version] $version $sample $false
            Measure-OneLaunch $paths[$version] $version $sample $true
        }
    }
} finally {
    $env:VISIONSELECT_DATA_DIR = $previousData
    $env:WEBVIEW2_USER_DATA_FOLDER = $previousProfile
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $previousArguments
    for ($i = 0; $i -lt $folders.Count; $i++) {
        $folder = (Resolve-Path -LiteralPath $folders[$i]).Path
        if ($folder -ne (Join-Path $roots[$i] "$prefix-$i")) { throw "测试目录校验失败" }
        for ($attempt = 0; $attempt -lt 10; $attempt++) {
            try {
                Remove-Item -LiteralPath $folder -Recurse -Force -ErrorAction Stop
                break
            } catch {
                if ($attempt -eq 9) { throw }
                Start-Sleep -Milliseconds 500
            }
        }
    }
}
