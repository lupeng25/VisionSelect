use super::*;

#[derive(Debug, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum SamplingGoal {
    Defect { size_mm: f64, pixels: f64 },
    Measurement { size_mm: f64, pixels: f64 },
    Position { size_mm: f64, pixels: f64 },
}

impl SamplingGoal {
    pub(super) fn limit(self) -> Result<(f64, Option<(f64, &'static str)>)> {
        let (size, budget, label) = match self {
            Self::Defect { size_mm, pixels } => (size_mm, pixels, "最小缺陷实际覆盖"),
            Self::Measurement { size_mm, pixels } => (size_mm, pixels, "公差全宽实际覆盖"),
            Self::Position { size_mm, pixels } => (size_mm, pixels, "定位误差预算实际覆盖"),
        };
        positive(size, "需求尺寸")?;
        positive(budget, "期望覆盖像素数")?;
        let limit = size * 1000. / budget;
        positive(limit, "换算像素当量")?;
        Ok((limit, Some((size, label))))
    }
}

#[derive(Debug, Deserialize)]
pub struct LensReview {
    pub(super) wd_min: Option<f64>,
    wd_max: Option<f64>,
    nominal_wd: Option<f64>,
    circle_mm: Option<f64>,
    lp_mm: Option<f64>,
    height_range: Option<f64>,
    dof_mm: Option<f64>,
    f_number: Option<f64>,
    coc_px: Option<f64>,
    distortion: Option<f64>,
    distortion_max: Option<f64>,
    angle: Option<f64>,
    angle_max: Option<f64>,
}

fn optional(value: Option<f64>, name: &str, zero: bool) -> Result<()> {
    if let Some(v) = value {
        range(v, name, if zero { 0. } else { 0.000001 }, 1e8)?;
    }
    Ok(())
}

impl LensReview {
    pub(super) fn check(
        &self,
        r: &mut CalculationResult,
        m: f64,
        distance: Option<f64>,
        focal: Option<f64>,
        diagonal: f64,
        pitch: f64,
    ) -> Result<()> {
        for (v, name) in [
            (self.wd_min, "可用最小距离"),
            (self.wd_max, "可用最大距离"),
            (self.circle_mm, "像圈"),
            (self.lp_mm, "镜头解析力"),
            (self.nominal_wd, "标称工作距离"),
            (self.dof_mm, "可用景深"),
            (self.f_number, "光圈"),
            (self.coc_px, "弥散圆"),
        ] {
            optional(v, name, false)?;
        }
        for (v, name) in [
            (self.height_range, "高度变化"),
            (self.distortion, "绝对畸变"),
            (self.distortion_max, "畸变上限"),
            (self.angle, "远心度"),
            (self.angle_max, "远心度上限"),
        ] {
            optional(v, name, true)?;
        }
        if self.wd_min.zip(self.wd_max).is_some_and(|(lo, hi)| lo > hi) {
            return Err("可用最小距离不能大于可用最大距离。".into());
        }
        let mut issues = vec![];
        let mut pending = vec![];
        let wd = distance.or(self.nominal_wd);
        if let Some(d) = wd {
            if self.wd_min.is_some_and(|lo| !within(lo, d))
                || self.wd_max.is_some_and(|hi| !within(d, hi))
            {
                issues.push("工作距离超出安装范围");
            }
        } else if self.wd_min.is_some() || self.wd_max.is_some() {
            pending.push("标称工作距离");
        }
        if let Some(circle) = self.circle_mm {
            r.metric(
                "circle_margin",
                "像圈余量",
                Some(circle - diagonal),
                "mm",
                3,
            );
            if !within(diagonal, circle) {
                issues.push("像圈不足");
            }
        } else {
            pending.push("像圈");
        }
        let nyquist = 500. / pitch;
        r.metric("nyquist", "传感器奈奎斯特频率", Some(nyquist), "lp/mm", 2);
        if let Some(lp) = self.lp_mm {
            if !within(nyquist, lp) {
                pending.push("解析力低于传感器采样上限，需核对实际目标频率下的对比度");
            }
        } else {
            pending.push("镜头解析力");
        }
        r.notes.push("奈奎斯特频率按 500 ÷ 像元尺寸 μm 计算。镜头解析力需在相同光圈、视场位置和对比度条件下比较。".into());
        let mut depth = self.dof_mm;
        if depth.is_none()
            && let Some(f) = focal
            && let (Some(n), Some(c)) = (self.f_number, self.coc_px)
        {
            let circle = c * pitch / 1000.;
            // 对称薄透镜，瞳孔倍率约为 1。限制近似式的使用区间。
            if m <= 0.1 && n * circle / (m * f) <= 1. / 3. {
                depth = Some(2. * n * circle * (1. + m) / (m * m));
                r.formulas.push("定焦总景深粗估 ≈ 2 × F 值 × 像面弥散圆直径 mm × (1 + 倍率) ÷ 倍率²，假设瞳孔倍率为 1。".into());
                pending.push("估算景深须实测");
            } else {
                pending.push("景深近似超出适用范围，请提供实测值");
            }
        }
        if let Some(dof) = depth {
            r.metric(
                "depth",
                if self.dof_mm.is_some() {
                    "给定总景深"
                } else {
                    "估算总景深"
                },
                Some(dof),
                "mm",
                4,
            );
            if let Some(height) = self.height_range {
                r.metric("depth_margin", "景深余量", Some(dof - height), "mm", 4);
                if !within(height, dof) {
                    if self.dof_mm.is_some() {
                        issues.push("景深不足")
                    } else {
                        pending.push("估算景深不足")
                    }
                }
            }
        } else if self.height_range.is_some() {
            pending.push("当前条件下的景深");
        }
        for (actual, max, label) in [
            (self.distortion, self.distortion_max, "畸变"),
            (self.angle, self.angle_max, "远心度"),
        ] {
            if let Some(limit) = max {
                if let Some(v) = actual {
                    if !within(v, limit) {
                        issues.push(label)
                    }
                } else {
                    pending.push(label)
                }
            }
        }
        if !pending.is_empty() {
            r.notes
                .insert(0, format!("待复核：{}。", pending.join("、")));
            if r.status == "neutral" {
                r.status = "unknown".into();
            }
        }
        if !issues.is_empty() {
            r.status = "failed".into();
            r.summary = format!("当前参数存在冲突：{}", issues.join("、"));
        }
        Ok(())
    }
}

#[derive(Debug, Deserialize, Default)]
#[serde(tag = "mode", rename_all = "snake_case")]
enum Rate {
    #[default]
    Manual,
    Conveyor {
        metres_min: f64,
        pitch_mm: f64,
        shots: u32,
    },
    PerMinute {
        pieces: f64,
        pitch_mm: f64,
        shots: u32,
    },
    PerSecond {
        pieces: f64,
        pitch_mm: f64,
        shots: u32,
    },
}

#[derive(Debug, Default, Deserialize)]
pub struct MotionPlan {
    #[serde(default)]
    rate: Rate,
    min_exposure: Option<f64>,
    max_fps: Option<f64>,
    flash_us: Option<f64>,
}
pub(super) struct Cadence {
    hz: f64,
    pitch: f64,
    shots: u32,
}
impl MotionPlan {
    pub(super) fn resolve(&self, p: &mut MotionInput) -> Result<Option<Cadence>> {
        for (v, name) in [
            (self.min_exposure, "相机最短曝光"),
            (self.max_fps, "相机最高帧率"),
            (self.flash_us, "频闪脉宽"),
        ] {
            optional(v, name, false)?;
        }
        let (hz, pitch, shots) = match self.rate {
            Rate::Manual => return Ok(None),
            Rate::Conveyor {
                metres_min,
                pitch_mm,
                shots,
            } => {
                positive(metres_min, "输送带速度")?;
                positive(pitch_mm, "产品中心距")?;
                (metres_min * 1000. / 60. / pitch_mm, pitch_mm, shots)
            }
            Rate::PerMinute {
                pieces,
                pitch_mm,
                shots,
            } => (pieces / 60., pitch_mm, shots),
            Rate::PerSecond {
                pieces,
                pitch_mm,
                shots,
            } => (pieces, pitch_mm, shots),
        };
        positive(pitch, "产品中心距")?;
        positive(hz, "每秒产量")?;
        if shots == 0 {
            return Err("每件拍摄次数必须为正整数。".into());
        }
        p.speed = hz * pitch;
        p.fps = hz * f64::from(shots);
        Ok(Some(Cadence { hz, pitch, shots }))
    }
    pub(super) fn check(
        &self,
        r: &mut CalculationResult,
        p: &MotionInput,
        cadence: Option<Cadence>,
        limit: f64,
    ) -> Result<()> {
        if let Some(c) = cadence {
            r.metric("speed", "换算线速度", Some(p.speed), "mm/s", 4);
            r.metric("pieces_min", "换算产能", Some(c.hz * 60.), "件/min", 3);
            r.metric("trigger_hz", "每件一次触发频率", Some(c.hz), "Hz", 4);
            r.metric("min_fps", "最低平均采集帧率", Some(p.fps), "fps", 4);
            r.metric("cycle_ms", "单件节拍", Some(1000. / c.hz), "ms", 3);
            r.formulas.push(format!("按等间距连续输送，线速度 = 每秒产量 × 中心距 {} mm，最低平均帧率 = 每秒产量 × {} 张。",c.pitch,c.shots));
            r.notes.insert(
                0,
                "按均匀拍摄估算。若单件连续多拍，另查突发帧间隔、缓存和触发重叠限制。".into(),
            );
            r.apply_description = "应用换算后的线速度和最低平均采集帧率，以及曝光与拖影要求".into();
        }
        let mut conflicts = Vec::new();
        if self.min_exposure.is_some_and(|v| !within(v, p.exposure)) {
            conflicts.push("曝光短于相机下限");
        }
        if self.max_fps.is_some_and(|v| !within(p.fps, v)) {
            conflicts.push("所需帧率超过相机上限");
        }
        if self.min_exposure.is_some_and(|v| !within(v, limit)) {
            r.notes.insert(
                0,
                "连续照明下，相机最短曝光超过综合上限。考虑减速、改变采样或验证同步频闪。".into(),
            );
        }
        if let Some(flash) = self.flash_us {
            if !within(flash, p.exposure) {
                conflicts.push("频闪脉宽超过曝光窗口");
            }
            r.metric(
                "flash_blur",
                "仅频闪照明下的拖影",
                Some(p.speed * flash / (1000. * p.sampling_um)),
                "px",
                4,
            );
            r.notes.insert(0,"频闪值只作对照。须抑制环境光，确认全局曝光窗口覆盖光脉冲及触发抖动。主结论仍按连续光计算。".into());
        }
        if !conflicts.is_empty() {
            if r.status == "failed" {
                conflicts.push("连续光曝光超限");
            }
            r.status = "failed".into();
            r.summary = conflicts.join("，");
        }
        Ok(())
    }
}

fn one() -> u32 {
    1
}
#[derive(Debug, Deserialize)]
pub struct Stream {
    resolution_x: f64,
    resolution_y: f64,
    pixel_format: String,
    fps: f64,
    #[serde(default = "one")]
    count: u32,
    file_mb: Option<f64>,
}
#[derive(Debug, Default, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
enum Policy {
    #[default]
    All,
    Ng {
        percent: f64,
    },
    Sample {
        every: u32,
    },
}
#[derive(Debug, Deserialize)]
struct Schedule {
    hours: f64,
    days: u32,
}
#[derive(Debug, Default, Deserialize)]
pub struct Recording {
    #[serde(default)]
    independent: bool,
    #[serde(default)]
    extra: Vec<Stream>,
    #[serde(default)]
    policy: Policy,
    schedule: Option<Schedule>,
    disk_mbps: Option<f64>,
}
impl Stream {
    fn bytes(&self) -> Result<f64> {
        pixels(self.resolution_x, self.resolution_y)?;
        positive(self.fps, "目标帧率")?;
        if !(1..=10000).contains(&self.count) {
            return Err("每组相机数量应为 1 到 10000 的整数。".into());
        }
        optional(self.file_mb, "平均存图大小", false)?;
        frame_bytes(self.resolution_x, self.resolution_y, &self.pixel_format)
            .ok_or("不支持的像素格式，请选择明确的传输格式。".into())
    }
}
impl DataInput {
    pub(super) fn calculate(self) -> Result<CalculationResult> {
        let config = &self.recording;
        positive(self.bandwidth_mbps, "链路额定带宽")?;
        range(self.utilization_percent, "可用带宽比例", 1., 100.)?;
        optional(config.disk_mbps, "硬盘持续写入速度", false)?;
        if config.extra.len() > 15 {
            return Err("最多配置 16 组相机。".into());
        }
        let (seconds, days) = if let Some(s) = &config.schedule {
            range(s.hours, "每日运行时间", 0.000001, 24.)?;
            if !(1..=36500).contains(&s.days) {
                return Err("保存天数需在 1 到 36500 之间。".into());
            }
            (s.hours * 3600., f64::from(s.days))
        } else {
            (required(self.duration_seconds, "记录时长")?, 1.)
        };
        let capacity = self.bandwidth_mbps * self.utilization_percent / 100.;
        let (mut total, mut worst, mut storage, mut frames, mut kept, mut write, mut peak) =
            (0., 0_f64, 0., 0., 0., 0., 0.);
        let mut cameras = 0;
        let mut group_rates = vec![];
        for stream in std::iter::once(&self.primary).chain(&config.extra) {
            let bytes = stream.bytes()?;
            let count = f64::from(stream.count);
            let rate = bytes * stream.fps / 1e6;
            let n = count_ceil(stream.fps * seconds);
            if n > 9_007_199_254_740_991.0 / (days * count) {
                return Err("预计帧数过大，请核对帧率及保存时间。".into());
            }
            let saved = match config.policy {
                Policy::All => n,
                Policy::Ng { percent } => {
                    range(percent, "NG 比例", 0., 100.)?;
                    count_ceil(n * percent / 100.)
                }
                Policy::Sample { every } => {
                    if every == 0 {
                        return Err("抽样间隔必须为正整数。".into());
                    }
                    count_ceil(n / f64::from(every))
                }
            };
            let size = stream.file_mb.unwrap_or(bytes / 1e6);
            cameras += stream.count;
            group_rates.push(rate * count);
            total += rate * count;
            worst = worst.max(rate);
            frames += n * count * days;
            kept += saved * count * days;
            storage += saved * count * days * size / 1000.;
            write += size * saved * count / seconds;
            peak += size * stream.fps * count;
        }
        if frames > 9_007_199_254_740_991.0 {
            return Err("合计帧数超过可靠计数范围。".into());
        }
        let load = if config.independent { worst } else { total };
        let disk_over = config.disk_mbps.is_some_and(|v| !within(write, v));
        let failed = !within(load, capacity);
        let summary = match (failed, disk_over) {
            (true, true) => "链路带宽和平均写盘速度均不足",
            (true, false) => "图像载荷超过设定可用带宽",
            (false, true) => "平均写盘需求超过硬盘持续写入速度",
            (false, false) => "图像载荷在设定可用带宽内",
        };
        let mut r = CalculationResult::new(
            if failed || disk_over {
                "failed"
            } else {
                "passed"
            },
            summary,
        );
        let bytes = self.primary.bytes()?;
        let available = if config.independent {
            capacity
        } else {
            (capacity - (total - group_rates[0])).max(0.) / f64::from(self.primary.count)
        };
        r.metric("payload", "全部相机传输载荷", Some(total), "MB/s", 3);
        r.metric("storage", "预计存图容量", Some(storage), "GB", 4);
        r.metric("frame_size", "首组单帧图像大小", Some(bytes / 1e6), "MB", 6);
        r.metric("frame_count", "完整采集帧数", Some(frames), "帧", 0);
        r.metric(
            "usable_bandwidth",
            "单链路可用带宽",
            Some(capacity),
            "MB/s",
            3,
        );
        r.metric(
            "max_fps",
            "首组单台理论帧率上限",
            Some(available * 1e6 / bytes),
            "fps",
            3,
        );
        r.metric("link_load", "最繁忙链路载荷", Some(load), "MB/s", 3);
        r.metric(
            "link_margin",
            "单链路剩余带宽",
            Some(capacity - load),
            "MB/s",
            3,
        );
        r.metric("saved_frames", "预计保存帧数", Some(kept), "帧", 0);
        r.metric("disk_write", "运行时平均写盘需求", Some(write), "MB/s", 4);
        r.metric("full_write", "全量保存写盘需求", Some(peak), "MB/s", 4);
        if group_rates.len() > 1 {
            for (i, v) in group_rates.iter().enumerate() {
                r.metric(
                    &format!("group_{}", i + 1),
                    &format!("第 {} 组传输载荷", i + 1),
                    Some(*v),
                    "MB/s",
                    3,
                );
            }
        }
        r.formulas=vec!["原始单帧字节 = 向上取整（每行像素 × 传输位数 ÷ 8）× 行数".into(),"总载荷 = 各组单帧 MB × 帧率 × 台数之和。共享链路按合计值，独立链路按单台最大值校核。".into(),"存储 GB = 各组每台每期保存帧数 × 台数 × 天数 × 存图 MB 之和 ÷ 1000。按每台、每期向上取整。".into()];
        r.notes=vec![format!("共 {cameras} 台，{}。仅首组帧率参与反算，其余各组保持给定帧率。",if config.independent{"每台使用等带宽的独立链路，仍需复核主机总线"}else{"共用一条链路"}),"Mono10 / Mono12 以 16 位容器传输，打包格式按整行字节对齐。MB、GB 为十进制，额外协议开销、行填充、Chunk 及文件元数据另计。".into(),"选择保存策略和压缩文件大小只影响存储。NG 比例按帧估算，集中出现时写盘峰值可能更高。留空按未压缩像素数据估算。".into()];
        if !disk_over && config.disk_mbps.is_some_and(|v| !within(peak, v)) {
            r.notes.insert(
                0,
                "全量连续写入超过磁盘能力，请确认突发存图的缓存与排队时间。".into(),
            );
        }
        r.apply = json!({"fps":self.primary.fps,"pixel_format":self.primary.pixel_format});
        r.apply_description = "仅应用首组单台的目标帧率和像素格式，保留工作台相机".into();
        Ok(r)
    }
}
