param(
    [switch]$InitializeBaseline,
    [string]$OutputPath = '.codex_tmp/catalog-diff/latest.json'
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectRoot

function Get-ModelSet([object[]]$rows) {
    $set = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($row in $rows) {
        if ($row.model) { [void]$set.Add([string]$row.model) }
    }
    return ,$set
}

function Get-MvotemRows([int]$id) {
    $body = @{ field = @(); ID = $id } | ConvertTo-Json -Compress
    $response = Invoke-RestMethod 'https://www.mvotem.com/xxapi/api.php' -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 30
    if ($null -eq $response.data) { throw "慕藤光 ID=$id 未返回数据" }
    return @($response.data)
}

$cameraRows = @(
    @(Import-Csv 'resources/data/cameras.csv') +
    @(Import-Csv 'resources/data/verified_cameras_20260928.csv') +
    @(Import-Csv 'resources/data/hikrobot_cameras_20260928.csv') +
    @(Import-Csv 'resources/data/daheng_cameras_20260928.csv') +
    @(Import-Csv 'resources/data/cameras_20261223.csv')
)
$lensRows = @(
    @(Import-Csv 'resources/data/lenses.csv') +
    @(Import-Csv 'resources/data/canrill_lenses.csv') +
    @(Import-Csv 'resources/data/mvotem_lenses.csv') +
    @(Import-Csv 'resources/data/guiguang_lenses.csv') +
    @(Import-Csv 'resources/data/lenses_20261223.csv')
)
$lightRows = @(
    @(Import-Csv 'resources/data/lights.csv') +
    @(Import-Csv 'resources/data/lights_20261223.csv')
)
$threeDRows = @(
    @((Get-Content 'resources/data/three_d_cameras.json' -Raw | ConvertFrom-Json).cameras) +
    @((Get-Content 'resources/data/verified_three_d_20260928.json' -Raw | ConvertFrom-Json).cameras) +
    @((Get-Content 'resources/data/three_d_20261223.json' -Raw | ConvertFrom-Json).cameras)
)
$local = @{
    hikrobot_camera = Get-ModelSet @($cameraRows | Where-Object manufacturer -eq 'Hikrobot')
    hikrobot_lens = Get-ModelSet @($lensRows | Where-Object manufacturer -eq 'Hikrobot')
    hikrobot_three_d = Get-ModelSet @($threeDRows | Where-Object manufacturer -eq '海康机器人')
    daheng_camera = Get-ModelSet @($cameraRows | Where-Object manufacturer -eq 'Daheng Imaging')
    mvotem_lens = Get-ModelSet @($lensRows | Where-Object manufacturer -eq '慕藤光')
    mvotem_light = Get-ModelSet @($lightRows | Where-Object manufacturer -eq '慕藤光')
}

$official = @{}
$hikrobotType = Invoke-RestMethod 'https://www.hikrobotics.com/en/Api/Foreground/Vision/VisionProductType' -TimeoutSec 30
$categories = ($hikrobotType.data | Where-Object id -eq 78).children | Where-Object name -ne 'All Series'
$hikrobotRows = @()
foreach ($category in $categories) {
    $url = "https://www.hikrobotics.com/en/Api/Foreground/Vision/VisionProductContent?firstModuleId=78&page=1&secondaryModuleId=$($category.id)&size=300&showEol=true"
    $response = Invoke-RestMethod $url -TimeoutSec 30
    $listing = $response.data.VisionProductContent
    if ($response.status -ne 'success' -or $listing.pages -ne 1 -or @($listing.records).Count -ne $listing.total) {
        throw "海康相机目录未完整返回：$($category.name)"
    }
    $hikrobotRows += @($listing.records)
}
$official.hikrobot_camera = @($hikrobotRows | Where-Object productModel | ForEach-Object {
    [pscustomobject]@{
        model = [string]$_.productModel
        status = [string]$_.productTrends
        url = "https://www.hikrobotics.com/en/machinevision/productdetail/?id=$($_.id)"
    }
} | Sort-Object model -Unique)

foreach ($categoryGroup in @(
    @{ key = 'hikrobot_lens'; parents = @(40); allowedChildren = @(49, 180) },
    @{ key = 'hikrobot_three_d'; parents = @(212, 217, 218); allowedChildren = @() }
)) {
    $found = @()
    foreach ($parentId in $categoryGroup.parents) {
        $children = ($hikrobotType.data | Where-Object id -eq $parentId).children
        foreach ($child in $children) {
            if ($categoryGroup.allowedChildren.Count -and $child.id -notin $categoryGroup.allowedChildren) { continue }
            $url = "https://www.hikrobotics.com/en/Api/Foreground/Vision/VisionProductContent?firstModuleId=$parentId&page=1&secondaryModuleId=$($child.id)&size=300&showEol=true"
            $response = Invoke-RestMethod $url -TimeoutSec 30
            $listing = $response.data.VisionProductContent
            if ($response.status -ne 'success') { throw "海康产品目录读取失败：$($child.name)" }
            if ($listing.total -eq 0) { continue }
            if ($listing.pages -ne 1 -or @($listing.records).Count -ne $listing.total) {
                throw "海康产品目录未完整返回：$($child.name)"
            }
            $found += @($listing.records)
        }
    }
    $official[$categoryGroup.key] = @($found | Where-Object productModel | ForEach-Object {
        [pscustomobject]@{
            model = [string]$_.productModel
            status = [string]$_.productTrends
            url = "https://www.hikrobotics.com/en/machinevision/productdetail/?id=$($_.id)"
        }
    } | Sort-Object model -Unique)
}

$excludedLensModels = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
@('多镜头组', 'MELT-4H-200', 'MELT-4H-300', 'MLAF-500', 'MLAF-7V', 'MPB-16-2R30W', 'MPB-35-2R70W') |
    ForEach-Object { [void]$excludedLensModels.Add($_) }
$official.mvotem_lens = @(
    Get-MvotemRows 99 |
        Where-Object { $_.ext_jt_xh -and -not $excludedLensModels.Contains([string]$_.ext_jt_xh) } |
        ForEach-Object {
            [pscustomobject]@{
                model = [string]$_.ext_jt_xh
                status = '官网在线选型'
                url = "https://www.mvotem.com/list_99/$($_.contentid).html"
            }
        } |
        Sort-Object model -Unique
)
$official.mvotem_light = @(
    Get-MvotemRows 100 |
        Where-Object { $_.ext_gy_xh -and $_.ext_gy_leixin -notmatch '控制器|电路' } |
        ForEach-Object {
            [pscustomobject]@{
                model = [string]$_.ext_gy_xh
                status = '官网在线选型'
                url = "https://www.mvotem.com/list_100/$($_.contentid).html"
            }
        } |
        Sort-Object model -Unique
)

$catalogHtml = (Invoke-WebRequest 'https://en.daheng-imaging.com/show-975-3327-1.html' -TimeoutSec 30).Content
$cameraStart = $catalogHtml.IndexOf('<dt><a>MERCURY3')
$cameraEnd = $catalogHtml.IndexOf('<dt><a>Lenses')
if ($cameraStart -lt 0 -or $cameraEnd -le $cameraStart) { throw '大恒官网相机系列导航结构发生变化' }
$cameraSection = $catalogHtml.Substring($cameraStart, $cameraEnd - $cameraStart)
$categoryIds = @([regex]::Matches($cameraSection, 'prolists&catid=(\d+)') | ForEach-Object { [int]$_.Groups[1].Value } | Sort-Object -Unique)
$dahengModelUrls = @{}
foreach ($categoryId in $categoryIds) {
    $url = "https://en.daheng-imaging.com/index.php?m=content&c=index&a=prolists&catid=$categoryId"
    $pageHtml = (Invoke-WebRequest $url -TimeoutSec 30).Content
    foreach ($match in [regex]::Matches($pageHtml, '<td class="td1" title="([^"]+)">[\s\S]{0,600}?<a href="([^"]*show-[^"]+)"')) {
        $model = [System.Net.WebUtility]::HtmlDecode($match.Groups[1].Value.Trim())
        if (-not $dahengModelUrls.ContainsKey($model)) {
            $dahengModelUrls[$model] = "https://en.daheng-imaging.com$($match.Groups[2].Value)"
        }
    }
}
if ($dahengModelUrls.Count -lt 200) { throw "大恒官网仅返回 $($dahengModelUrls.Count) 个相机型号，疑似不完整" }
$official.daheng_camera = @($dahengModelUrls.GetEnumerator() | ForEach-Object {
    [pscustomobject]@{ model = $_.Key; status = '官网目录'; url = $_.Value }
} | Sort-Object model)

$baselinePath = 'resources/data/official_catalog_baseline_20260928.json'
$current = [ordered]@{}
foreach ($key in @('hikrobot_camera', 'hikrobot_lens', 'hikrobot_three_d', 'daheng_camera', 'mvotem_lens', 'mvotem_light')) {
    $current[$key] = @($official[$key])
}
if ($InitializeBaseline) {
    if (Test-Path -LiteralPath $baselinePath) { throw "基线已存在：$baselinePath" }
    $current | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $baselinePath -Encoding utf8
    "已建立官网目录基线：$baselinePath"
    exit 0
}
if (-not (Test-Path -LiteralPath $baselinePath)) { throw "缺少基线：$baselinePath；请先执行 -InitializeBaseline" }
$baseline = Get-Content -LiteralPath $baselinePath -Raw | ConvertFrom-Json
$report = [ordered]@{ checked_at = (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz'); categories = [ordered]@{} }
foreach ($key in $current.Keys) {
    $previous = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $previousStatus = @{}
    @($baseline.$key) | ForEach-Object {
        [void]$previous.Add([string]$_.model)
        $previousStatus[[string]$_.model] = [string]$_.status
    }
    $now = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $currentStatus = @{}
    @($current[$key]) | ForEach-Object {
        [void]$now.Add([string]$_.model)
        $currentStatus[[string]$_.model] = [string]$_.status
    }
    $newSinceBaseline = @($now | Where-Object { -not $previous.Contains($_) } | Sort-Object)
    $removedSinceBaseline = @($previous | Where-Object { -not $now.Contains($_) } | Sort-Object)
    $statusChanged = @($now | Where-Object {
        $previous.Contains($_) -and $previousStatus[$_] -ne $currentStatus[$_]
    } | Sort-Object | ForEach-Object {
        [pscustomobject]@{ model = $_; previous = $previousStatus[$_]; current = $currentStatus[$_] }
    })
    $missingLocal = @($now | Where-Object { -not $local[$key].Contains($_) } | Sort-Object)
    $newDetails = @($current[$key] | Where-Object { -not $previous.Contains([string]$_.model) })
    $missingDetails = @($current[$key] | Where-Object { -not $local[$key].Contains([string]$_.model) })
    $report.categories[$key] = [ordered]@{
        official_count = $now.Count
        local_count = $local[$key].Count
        newly_listed = $newSinceBaseline
        newly_listed_details = $newDetails
        no_longer_listed = $removedSinceBaseline
        status_changed = $statusChanged
        missing_from_local = $missingLocal
        missing_from_local_details = $missingDetails
    }
    "$key：官网 $($now.Count)，本地 $($local[$key].Count)，基线后新增 $($newSinceBaseline.Count)，状态变化 $($statusChanged.Count)，待补 $($missingLocal.Count)"
}
$outputDirectory = Split-Path -Parent $OutputPath
if ($outputDirectory) { New-Item -ItemType Directory -Path $outputDirectory -Force | Out-Null }
$report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $OutputPath -Encoding utf8
"差分报告：$OutputPath"
