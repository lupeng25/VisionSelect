# VisionSelect 工程工作台

面向工业机器视觉选型的本地应用，使用 **Rust + React/TypeScript + Tauri 2**，提供 Windows 桌面端与安卓适配。围绕设备组合与现场条件工作，修改参数后即时校核二维成像或三维轮廓采样。新工程不再依赖 Qt、C++ 或 CMake。

## 当前能力

- 四套可切换皮肤：石墨、瓷白、暖砂、雾青。点击左下角“外观皮肤”即时切换，重启后自动恢复；页面、图示和原生标题栏同步适配。界面采用柔和层次与短时过渡，并支持系统减少动态效果偏好。
- 官方资料与程序独立发布。在“硬件资料库 → 官方资料更新”核对版本、安装离线包或回滚。详见[更新、迁移与发布说明](docs/官方硬件资料独立更新.md)。
- 全新安装内置 2,123 款面阵相机、2,736 款镜头、2,193 款光源和 294 款三维设备，共 7,346 条。用户导入的设备另计。详见[本次补库记录](docs/产品库增量_20261223.md)和[国产镜头补库记录](docs/国产镜头补库记录.md)。
- 按硬件分类组合筛选规格，支持接口、类型、数值区间及“未公开”条件；常用条件直接显示，更多条件展开查看，可单项移除或一键清空。资料库与工作台选设备弹窗共用此功能，详见 [硬件规格筛选方案](docs/硬件规格筛选方案.md)。
- 二维成像：视场、像素当量、接口、像圈、工作距离、景深条件、运动拖影和传输载荷。
- 独立 2D 选型计算：从最小缺陷、公差或定位要求推算像素，按两轴分辨率、焦距或倍率与可覆盖靶面初筛设备。支持安装空间、景深、生产节拍、频闪、多相机带宽和按策略存图估算。计算草稿独立保留，可读取方案并明确应用参数。使用方法与计算边界见 [二维选型计算方案](docs/二维选型计算方案.md)。
- 独立 3D 选型计算支持线激光轮廓仪，覆盖视场与量程、采样与精度、速度与轮廓频率、编码器与触发、曝光与运动、数据与节拍。可按现场条件筛选相机、对比最多三款并应用到方案。详见 [3D 线扫选型计算与验证](docs/3D线扫选型计算与验证.md)。
- 三维采样：量程、重复精度、公开截面覆盖、轮廓频率、曝光周期与编码器采样。快照设备不套用轮廓扫描公式。
- 本地 SQLite 方案保存、设备参数快照、参考方案对照、JSON 导入导出。
- 在硬件资料库中选择“添加硬件”，可手动新增、复制型号、粘贴规格或批量导入 Excel 和 CSV。支持直接修正错误行、按字段保留原值、导出用户硬件与撤销变更。详见[硬件添加与导入](docs/硬件表格导入方案.md)。
- 三维 JSON 和旧版 SQLite 也按字段预览合并，默认只补空，覆盖时忽略空值。三维表格可补录曝光上下限、编码器频率及触发能力。未公开的值请留空。
- 导出中文 HTML 校核记录，可用浏览器打印为 PDF。

未公开规格显示“待确认”。物方像素当量并不等于测量精度，目录光源尺寸也不代表有效照明范围。方案不控制真实相机或运动设备。

## Windows 开发

本次重建使用 Windows、Rust 1.96 MSVC 工具链、Node.js 24 和 PowerShell 7。需要 Microsoft C++ 构建工具及 Windows SDK 为 Rust 链接本机程序；运行桌面程序需要 WebView2。项目自身源码使用 Rust 与 TypeScript。

```powershell
npm ci
npm run desktop
```

桌面模式由 Tauri 直接调用 Rust 核心，不需要单独运行 API 服务。用于浏览器开发和测试时，在两个终端分别运行：

```powershell
npm run dev:api
```

```powershell
npm run dev
```

浏览器地址为 http://127.0.0.1:1420，开发 API 只绑定 127.0.0.1:4318。浏览器预览也调用真实 Rust 核心。默认开发数据位于 `.codex_tmp/rust-dev-data`，可用环境变量 `VISIONSELECT_DATA_DIR` 指定隔离数据目录。

## 验证与打包

安卓版本与桌面共用 Rust 核心，支持离线资料查询、选型计算和本机方案保存。手机使用底部导航、单栏工作台，平板使用双栏布局。安卓开发与 ARM64 测试包命令为 `npm run android:init`、`npm run android`、`npm run android:build`；工具链、文件访问、签名与验证边界见[安卓版本实施方案](docs/安卓版本实施方案.md)。

```powershell
cargo fmt --all --check
cargo test --workspace
npm test
npm run build
npx playwright install chromium
npm run test:e2e
pwsh -NoProfile -File tools/check_text_encoding.ps1
npm run desktop:build
```

端到端测试自动启动 Rust API 和 Vite；运行前请停止占用上述两个端口的开发服务。测试数据使用独立的 `.codex_tmp/e2e-data` 目录，不读取桌面用户数据。

桌面程序输出到 `target/release/visionselect-desktop.exe`，Windows 安装包输出到 `target/release/bundle/nsis/`。便携部署须同时复制同目录下的 `data/catalog.sqlite` 并保留目录结构。向其他 Windows 机台交付时，请使用 `VisionSelect_3.0.0_x64-setup.exe` 安装包，不要只复制主程序 EXE。安装包内含 WebView2 离线安装程序，在目标机缺少运行时时自动安装，无需再单独运行 `MicrosoftEdgeWebView2RuntimeInstallerX64.exe`。构建安装包时需要联网获取该运行程序，安装包体积会相应增大。

桌面性能回归可用 `node tools/measure_desktop.cjs target/release/visionselect-desktop.exe`，在独立数据目录测量启动、页面交互、方案分页和并发导入。环境要求、指标口径和优化前后对比见[桌面性能验证](docs/桌面性能验证.md)。

产品库性能回归在同一命令后加 `--catalog`，可用 `--baseline 旧版EXE路径` 交替对比相同产品库的两个版本。首次分类查询、重复筛选、界面响应和启动结果见[产品库性能优化与复测](docs/产品库性能优化.md)。

Windows 启动对照使用 `pwsh -NoProfile -File tools/measure_startup.ps1 -Executable target/release/visionselect-desktop.exe`。默认在系统应用数据目录下创建隔离样本。可用 `-Baseline` 对照旧版、用 `-CpuCount 2` 限制逻辑处理器。磁盘分组、分段耗时和复测命令见[启动性能复测](docs/启动性能复测.md)。

窗口关闭回归可在本机 Windows 桌面会话中运行 `pwsh -NoProfile -File tools/test_desktop_close.ps1`；指定其他构建时使用 `-Executable` 参数。脚本只操作自行启动的隔离验证窗口，检查直接关闭、保存后关闭以及未保存时的确认和取消。

皮肤桌面回归使用 `pwsh -NoProfile -File tools/test_desktop_themes.ps1`，在隔离环境中检查四套皮肤、原生标题栏明暗同步与退出重开恢复。设计与验证范围见 [主题皮肤方案](docs/主题皮肤方案.md)。

## 数据保护与迁移

`resources/data/` 的 5 个原始硬件资料文件完整保留，不参与界面或算法重写。首次运行从独立资料包建立官方库，个人硬件与工程方案分别保存在 `custom.sqlite` 和 `projects.sqlite`。`coolens_lenses_raw.csv` 作为原始来源资料保留，不重复计入镜头数量。

桌面用户数据默认位于系统应用数据目录下的 `com.visionselect.workbench`，具体路径可在“工作台说明”中查看；桌面模式也支持通过 `VISIONSELECT_DATA_DIR` 环境变量指定隔离数据目录。首次升级会自动迁移原有 `visionselect.sqlite` 并保留原文件。其他旧 SQLite 产品库或三维 JSON 仍从“添加硬件”导入。

在“我的方案”中打开“备份与恢复”。导入写入前自动备份，恢复前也会备份当前库。新版备份位于 `backups/`。恢复将替换个人硬件和已保存方案，官方版本不变，原工作台保留为独立草稿。清理须确认保留数量，默认保留最近 10 份。草稿历史保存在本机，最多 5 个检查点。多个窗口编辑同一方案时，保存冲突可另存副本。

更换或移除相机、镜头以及改变工作距离后，实测视场与景深确认会取消，原数值保留。定焦近轴估算倍率超过 0.1× 时需实测确认。三维速度上限只计入已知约束，仍需核对未公开规格和建议裕量。

保存的方案包含设备参数快照，后续更新硬件库不会静默改变已有方案。工作中的有效参数会保存为当前环境的本地草稿；正式方案使用“保存方案”写入 SQLite。

## 工程结构

| 路径 | 职责 |
| --- | --- |
| `crates/vision-core` | 方案模型、目录、校核、导入和 SQLite 持久化 |
| `crates/vision-server` | 浏览器开发与交互测试使用的本机 API |
| `src-tauri` | 桌面启动、原生文件对话框与 Rust 命令 |
| `src` | React 工程工作台与界面样式 |
| `resources/data` | 保留的硬件原始数据 |
| `tests/e2e` | 连接真实 Rust API 的交互回归 |

重建边界见 [重建方案](docs/重建方案.md)，测试范围见 [重建验证记录](docs/重建验证记录.md)。旧源码和重建前未提交改动已在本机 `.codex_tmp/rust-rebuild-backup/` 归档；该目录不提交、不参与新工程构建。
