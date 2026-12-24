//! 线激光轮廓选型。距离与速度使用 mm、mm/s，曝光使用 μs，频率使用 Hz。
use crate::{Result, engine, model::*};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Limits {
    pub x_um: f64,
    pub z_resolution: Option<f64>,
    pub linearity: Option<f64>,
    pub motion: f64,
    pub above: Option<f64>,
    pub below: Option<f64>,
    pub feature_z: Option<f64>,
}
impl Limits {
    pub fn validate(&self) -> Result<()> {
        for v in [
            Some(self.x_um),
            self.z_resolution,
            self.linearity,
            Some(self.motion),
            self.feature_z,
        ]
        .into_iter()
        .flatten()
        {
            if !v.is_finite() || v <= 0. || v > 1e8 {
                return Err("三维采样与精度要求超出范围".into());
            }
        }
        for v in [self.above, self.below].into_iter().flatten() {
            if !v.is_finite() || !(0.0..=1e8).contains(&v) {
                return Err("安装高度范围无效".into());
            }
        }
        Ok(())
    }
}
pub fn eligible(h: &Hardware) -> bool {
    h.kind == Kind::ThreeD
        && matches!(
            h.text("technology").trim().to_lowercase().as_str(),
            "线激光轮廓"
                | "线激光轮廓仪"
                | "激光线轮廓"
                | "激光轮廓仪"
                | "激光线扫轮廓"
                | "laser line profiler"
                | "laser profiler"
                | "line laser profiler"
                | "laser triangulation line profiler"
        )
}
pub fn spacing(p: &Parameters) -> f64 {
    if p.trigger == "encoder" {
        p.travel / f64::from(p.pulses) * f64::from(p.per_profile)
    } else {
        p.scan_speed / p.rate
    }
}
pub fn rate(p: &Parameters) -> f64 {
    if p.trigger == "encoder" {
        p.pulse_rate / f64::from(p.per_profile)
    } else {
        p.rate
    }
}
pub fn count(length: f64, interval: f64) -> Option<f64> {
    let n = length / interval;
    if !interval.is_finite() || interval <= 0. || !n.is_finite() || n > 9_007_199_254_740_991. {
        return None;
    }
    let rounded = n.round();
    Some(if (n - rounded).abs() <= 1e-9 {
        rounded.max(1.)
    } else {
        n.ceil().max(1.)
    })
}
#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Solve {
    Rate,
    Speed,
    Pitch,
    Time,
}
#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Trigger {
    Free,
    External,
    Encoder,
}
#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Output {
    Height,
    Intensity,
    Both,
    Xyz,
    Xyzi,
    Custom,
}
#[derive(Deserialize)]
struct Input {
    width: f64,
    side: f64,
    height: f64,
    top: f64,
    bottom: f64,
    tolerance: f64,
    distance: Option<f64>,
    features: bool,
    dx: f64,
    dy: f64,
    dz: f64,
    nx: u32,
    ny: u32,
    x_um: f64,
    interval: f64,
    z_repeat: f64,
    z_resolution: Option<f64>,
    linearity: Option<f64>,
    repeat_factor: Option<f64>,
    solve: Solve,
    speed: f64,
    hz: f64,
    operating_hz: Option<f64>,
    length: f64,
    time_ms: f64,
    safety: f64,
    trigger: Trigger,
    mechanical: bool,
    travel: f64,
    pulses: u32,
    ppr: u32,
    multiplier: u32,
    diameter: f64,
    ratio: f64,
    divider: Option<u32>,
    pulse_hz: Option<f64>,
    exposure: f64,
    readout: f64,
    motion: f64,
    points: u32,
    output: Output,
    bytes: f64,
    aux_ms: f64,
    hours: f64,
    save_percent: f64,
    storage_gb: f64,
    link_mbps: f64,
}
fn check(value: f64, label: &str, zero: bool) -> Result<()> {
    if !value.is_finite() || !(0.0..=1e8).contains(&value) || (!zero && value == 0.) {
        return Err(format!(
            "{label}应为{}且不超过一亿",
            if zero { "非负数" } else { "正数" }
        ));
    }
    Ok(())
}
pub struct Plan {
    pub parameters: Parameters,
    pub result: Value,
}
pub fn plan(payload: &Value) -> Result<Plan> {
    let i: Input = serde_json::from_value(payload["input"].clone())
        .map_err(|e| format!("请检查三维输入，点数和脉冲数需为整数。{e}"))?;
    for (v, title) in [
        (i.side, "单边余量"),
        (i.top, "上方余量"),
        (i.bottom, "下方余量"),
        (i.tolerance, "安装公差"),
        (i.aux_ms, "辅助时间"),
        (i.height, "高度差"),
    ] {
        check(v, title, true)?
    }
    for (v, title) in [
        (i.width, "工件宽度"),
        (i.motion, "允许运动位移"),
        (i.hours, "工作时长"),
        (i.storage_gb, "可用容量"),
        (i.link_mbps, "网络带宽"),
        (i.save_percent, "保存比例"),
        (i.length, "扫描长度"),
        (i.safety, "采样裕量系数"),
    ] {
        check(v, title, false)?
    }
    if i.hours > 24. || i.save_percent > 100. || i.safety > 1. || i.safety < 0.01 {
        return Err("工作时长不得超过 24 小时，保存比例不超过 100%，裕量系数为 0.01–1".into());
    }
    let above = i.height + i.top + i.tolerance;
    let below = i.bottom + i.tolerance;
    if i.distance.is_some_and(|d| d <= above) {
        return Err("基准面距离必须大于工件高度、上方余量和安装公差之和".into());
    }
    let (x_um, interval, repeat) = if i.features {
        for (v, k) in [(i.dx, "特征宽度"), (i.dy, "特征长度"), (i.dz, "高度差目标")] {
            check(v, k, false)?
        }
        if i.nx == 0 || i.ny == 0 {
            return Err("期望采样点数必须为正整数".into());
        }
        let repeat = if let Some(factor) = i.repeat_factor {
            if factor < 1. {
                return Err("重复精度估算系数不能小于 1".into());
            }
            i.dz * 1000. / factor
        } else {
            i.z_repeat
        };
        (
            i.dx * 1000. / f64::from(i.nx),
            i.dy / f64::from(i.ny),
            repeat,
        )
    } else {
        (i.x_um, i.interval, i.z_repeat)
    };
    let encoder = matches!(i.trigger, Trigger::Encoder);
    if encoder && !matches!(i.solve, Solve::Rate | Solve::Time) {
        return Err("编码器等距触发请按速度或扫描时间求频率".into());
    }
    let (speed, interval, mut hz) = match i.solve {
        Solve::Rate => (i.speed, interval, i.speed / interval),
        Solve::Speed => (i.hz * interval, interval, i.hz),
        Solve::Pitch => (i.speed, i.speed / i.hz, i.hz),
        Solve::Time => {
            check(i.time_ms, "扫描时间", false)?;
            let speed = i.length * 1000. / i.time_ms;
            (speed, interval, speed / interval)
        }
    };
    if !encoder
        && matches!(i.solve, Solve::Rate | Solve::Time)
        && let Some(actual) = i.operating_hz
    {
        hz = actual
    }
    let (travel, pulses) = if i.mechanical && encoder {
        if ![1, 2, 4].contains(&i.multiplier) || i.ppr == 0 {
            return Err("倍频仅支持 1、2、4，PPR 必须是正整数".into());
        }
        check(i.diameter, "测量轮直径", false)?;
        check(i.ratio, "传动比", false)?;
        (
            std::f64::consts::PI * i.diameter / i.ratio,
            i.ppr.checked_mul(i.multiplier).ok_or("每转脉冲超限")?,
        )
    } else if encoder {
        (i.travel, i.pulses)
    } else {
        (1., 1)
    };
    if pulses == 0 || pulses > 100_000_000 {
        return Err("标定脉冲数应为 1 到一亿之间的整数".into());
    }
    check(travel, "标定距离", false)?;
    let step = travel / f64::from(pulses);
    let div = interval / step;
    let suggested = if (div - div.round()).abs() < 1e-9 {
        div.round()
    } else {
        div.floor()
    };
    let divider = if encoder {
        i.divider.unwrap_or(suggested.clamp(1., 1e8) as u32)
    } else {
        1
    };
    if divider == 0 || divider > 100_000_000 {
        return Err("每轮廓脉冲数应为 1 到一亿之间的整数".into());
    }
    let expected_pulse = speed / step;
    let pulse_rate = if encoder {
        i.pulse_hz.unwrap_or(expected_pulse)
    } else {
        1.
    };
    if encoder {
        hz = pulse_rate / f64::from(divider)
    }
    let p = Parameters {
        scan_width: i.width + 2. * i.side,
        z_range: above + below,
        z_repeat: repeat,
        scan_distance: i.distance,
        scan_length: i.length,
        scan_speed: speed,
        interval,
        rate: hz,
        safety: i.safety,
        trigger: match i.trigger {
            Trigger::Free => "free",
            Trigger::External => "external",
            Trigger::Encoder => "encoder",
        }
        .into(),
        travel,
        pulses,
        per_profile: divider,
        pulse_rate,
        scan_exposure: i.exposure,
        readout: i.readout,
        scan_limits: Some(Limits {
            x_um,
            z_resolution: i.z_resolution,
            linearity: i.linearity,
            motion: i.motion,
            above: Some(above),
            below: Some(below),
            feature_z: i.features.then_some(i.dz * 1000.),
        }),
        ..Default::default()
    };
    p.validate()?;
    if p.scan_width < 0.01
        || p.z_range < 0.01
        || repeat < 0.001
        || p.scan_length < 0.01
        || speed < 0.01
        || interval < 0.001
        || hz < 0.01
        || p.scan_exposure < 0.01
        || travel < 0.001
        || pulse_rate < 0.01
        || i.distance.is_some_and(|d| d < 0.01)
    {
        return Err(
            "推算值低于工作台允许范围，请核对单位（Y 间距至少 0.001 mm，Z 重复精度至少 0.001 μm）"
                .into(),
        );
    }
    let pitch = spacing(&p);
    let lines = count(i.length, pitch).ok_or("轮廓数量超出可靠计数范围")?;
    let required = count(i.length, interval).ok_or("所需轮廓超限")?;
    let suggested_lines = count(i.length, interval * i.safety).ok_or("建议轮廓超限")?;
    let points = count(p.scan_width, x_um / 1000.).ok_or("轮廓点数超出可靠计数范围")?;
    let min_hz = speed / interval;
    let recommended = min_hz / i.safety;
    let period = 1e6 / hz;
    let budget = period - i.readout;
    let motion_budget = i.motion * 1e6 / speed;
    let displacement = speed * i.exposure / 1e6;
    let bytes = match i.output {
        Output::Height => 2.,
        Output::Intensity => 1.,
        Output::Both => 3.,
        Output::Xyz => 12.,
        Output::Xyzi => 13.,
        Output::Custom => i.bytes,
    };
    check(bytes, "每点字节数", false)?;
    if i.points == 0 || i.points > 100_000_000 {
        return Err("单轮廓点数应为 1 到一亿之间的整数".into());
    }
    let line_bytes = f64::from(i.points) * bytes;
    let mbps = line_bytes * hz / 1e6;
    let part_mb = line_bytes * lines / 1e6;
    let scan_ms = i.length / speed * 1000.;
    let cycle = scan_ms + i.aux_ms;
    let hourly = part_mb * 3600. / cycle * i.save_percent / 100.;
    let daily = hourly * i.hours;
    let mut issues = vec![];
    let mut notes = vec![];
    if encoder {
        if suggested < 1. {
            issues.push("单个脉冲的位移超过目标间距，请提高编码器分辨能力")
        } else if pitch > interval + 1e-9 {
            issues.push("每轮廓脉冲过多，实际间距超过目标")
        }
        if (pulse_rate * step - speed).abs() > speed * 0.01 {
            issues.push("实测脉冲频率与轴速度相差超过 1%，请核对标定")
        }
    }
    if !encoder && pitch > interval + 1e-9 {
        issues.push("运行频率低于最低要求，Y 方向采样不足")
    }
    if pitch > interval * i.safety + 1e-9 {
        notes.push("可进一步减小间距以达到建议采样裕量")
    }
    if budget + 1e-9 < i.exposure {
        issues.push("曝光和读出超出单轮廓周期，请缩短曝光或降低扫描速度")
    }
    if displacement > i.motion + 1e-9 {
        issues.push("曝光期间位移超过设定上限")
    }
    if mbps * 8. > i.link_mbps * (1. + 1e-9) {
        issues.push("原始数据流超过链路带宽，请降低数据量或升级链路")
    }
    if f64::from(i.points) < points {
        notes.push("数据估算点数低于所需点数估计，请核实实际输出模式")
    }
    if lines > 100000. {
        notes.push("单件超过十万条轮廓，请核对控制器缓存和处理能力")
    }
    if !daily.is_finite()
        || daily <= 0.
        || !(i.storage_gb / daily).is_finite()
        || !(mbps * 800. / i.link_mbps).is_finite()
    {
        return Err("数据量或链路负载超出计算范围，请核对单位".into());
    }
    let result = json!({
        "width": p.scan_width,
        "range": p.z_range,
        "above": above,
        "below": below,
        "near": i.distance.map(|d|d-above),
        "far": i.distance.map(|d|d+below),
        "x_um": x_um,
        "interval": interval,
        "z_repeat": repeat,
        "required_points": points,
        "pitch": pitch,
        "speed": speed,
        "min_hz": min_hz,
        "recommended": recommended,
        "hz": hz,
        "required": required,
        "suggested_lines": suggested_lines,
        "lines": lines,
        "scan_ms": scan_ms,
        "step": step,
        "suggested_divider": suggested,
        "divider": divider,
        "pulse_hz": pulse_rate,
        "expected_pulse": expected_pulse,
        "period": period,
        "budget": budget,
        "motion_budget": motion_budget,
        "max_exposure": budget.min(motion_budget).max(0.),
        "displacement": displacement,
        "line_bytes": line_bytes,
        "mbps": mbps,
        "part_mb": part_mb,
        "load": mbps*800./i.link_mbps,
        "cycle": cycle,
        "per_min": 60000./cycle,
        "hourly": hourly,
        "daily": daily,
        "days": i.storage_gb/daily,
        "notes": notes,
        "issues": issues
    });
    Ok(Plan {
        parameters: p,
        result,
    })
}
pub fn evaluate(p: &Parameters, h: &Hardware) -> Result<Evaluation> {
    if !eligible(h) {
        return Err("仅支持线激光轮廓仪".into());
    }
    let mut project = Project {
        mode: Mode::Scanning,
        parameters: p.clone(),
        ..Default::default()
    };
    project.hardware[3] = Some(h.clone());
    engine::evaluate(&project)
}
pub fn calculate(payload: &Value) -> Result<Value> {
    let mut plan = plan(payload)?;
    let p = &plan.parameters;
    if !payload["camera"].is_null() {
        let camera: Hardware =
            serde_json::from_value(payload["camera"].clone()).map_err(|_| "设备参数格式错误")?;
        let corrected = crate::catalog_corrections::corrected(&camera);
        plan.result["evaluation"] = json!(evaluate(p, &corrected)?);
        plan.result["camera_speed"] =
            json!(corrected.number("scanRateMaxHz").map(|f| f * p.interval));
    }
    plan.result["patch"] = json!({
        "scan_width": p.scan_width,
        "z_range": p.z_range,
        "z_repeat": p.z_repeat,
        "scan_distance": p.scan_distance,
        "scan_length": p.scan_length,
        "scan_speed": p.scan_speed,
        "interval": p.interval,
        "rate": p.rate,
        "safety": p.safety,
        "trigger": p.trigger,
        "scan_exposure": p.scan_exposure,
        "readout": p.readout,
        "scan_limits": p.scan_limits
    });
    if p.trigger == "encoder" {
        for (k, v) in [
            ("travel", json!(p.travel)),
            ("pulses", json!(p.pulses)),
            ("per_profile", json!(p.per_profile)),
            ("pulse_rate", json!(p.pulse_rate)),
        ] {
            plan.result["patch"][k] = v;
        }
    }
    Ok(plan.result)
}
