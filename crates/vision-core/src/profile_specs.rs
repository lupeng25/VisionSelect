//! 原厂线扫几何补充。只有精确匹配的内置资料参与，现场配置与用户库保持原样。
use crate::model::Hardware;
use serde::Deserialize;
use serde_json::json;
use std::{collections::HashMap, sync::LazyLock};

const MANUAL: &str = "https://em.lmi3d.com/downloads/gocator/6.6/15159-6.6.9.2_MANUAL_User_Gocator_Line_Profile_Sensors_EN-US.pdf";
const ENCODER: &str =
    "https://support.lmi3d.com/hc/en-us/articles/360033662151-Maximum-encoder-rate";
const CONTROLLER: &str =
    "https://www.keyence.com/products/measure/laser-2d/lj-x8000/models/lj-x8000a/";

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum State {
    Verified,
    Conflict,
    Missing,
}

#[derive(Deserialize)]
struct Row {
    manufacturer: String,
    model: String,
    state: State,
    near: Option<f64>,
    reference: Option<f64>,
    far: Option<f64>,
    range: Option<f64>,
    fov_near: Option<f64>,
    fov_reference: Option<f64>,
    fov_far: Option<f64>,
    source: String,
    note: String,
}
static ROWS: LazyLock<HashMap<String, Row>> = LazyLock::new(|| {
    let mut rows = HashMap::new();
    for row in csv::Reader::from_reader(crate::catalog_pack::legacy_source("profile_specs.csv"))
        .deserialize::<Row>()
    {
        let row = row.expect("线扫原厂规格表格式错误");
        assert!(rows.insert(row.model.clone(), row).is_none());
    }
    rows
});

/// 编码器频率由接线、控制器与倍频决定。不能当作用户已确认的 encoderRateMaxHz。
fn controller_notes(h: &mut Hardware) {
    let s = &mut h.specs;
    if h.manufacturer == "LMI" {
        let manual = h.model != "Gocator 2715";
        s.insert("encoderDirectMaxHz".into(), json!(1000000));
        s.insert("encoderMasterMaxHz".into(), json!(300000));
        s.insert("encoderLimitNote".into(),json!("直连或 Master 100 约 1 MHz，经 Master 400 及以上约 300 kHz。按正交计数频率核对，Master 810 还需配置分频。"));
        s.insert(
            "encoderLimitSource".into(),
            json!(if manual {
                format!("{MANUAL}#page=147")
            } else {
                ENCODER.to_owned()
            }),
        );
        if manual {
            s.insert("exposureLimitNote".into(),json!("固件 6.6 单曝光上下限需从设备配置读取，Exposure.min 和 Exposure.max 各除以 1.024 换算为 μs。"));
            s.insert(
                "exposureLimitSource".into(),
                json!(format!("{MANUAL}#page=792")),
            );
        }
    } else if h.manufacturer == "基恩士"
        && (h.model.starts_with("LJ-X8") || h.model.starts_with("LJ-V7"))
    {
        s.insert("encoderLimitNote".into(),json!("仅配 LJ-X8000A 控制器时，二相 ×1 / ×2 / ×4 的 RS-422 上限为 1.6 / 3.2 / 6.4 MHz，开集电极为 100 / 200 / 400 kHz。"));
        s.insert("encoderLimitSource".into(), json!(CONTROLLER));
    } else if h.model == "SRI5340R-P" {
        s.insert(
            "exposureLimitNote".into(),
            json!("原厂应用说明给出 200 μs 工况，未给出可调上下限。"),
        );
        s.insert("exposureLimitSource".into(),json!("https://www.sincevision.com/industrial-sensors/3d-laser-profilers/sri-series/sri5000"));
    }
}

pub(super) fn apply(h: &mut Hardware) -> bool {
    if h.origin != "内置资料"
        || h.specs.contains_key("profileSpecStatus")
        || h.text("technology") != "线激光轮廓"
    {
        return false;
    }
    let Some(r) = ROWS.get(&h.model) else {
        return false;
    };
    if h.manufacturer != r.manufacturer {
        return false;
    }
    let lmi = h.manufacturer == "LMI";
    let corrected_2300 = h.model.starts_with("Gocator 23") && r.state == State::Verified;
    if corrected_2300
        && (!h.specs.contains_key("geometryCorrection")
            || h.text("sourceUrl") != super::GOCATOR_SOURCE)
    {
        return false;
    }
    let url = h.text("sourceUrl");
    let manufacturer_site = match h.manufacturer.as_str() {
        "LMI" => url.starts_with("https://lmi3d.com/") || url.starts_with("https://ap.lmi3d.com/"),
        "基恩士" => {
            url.starts_with("https://www.keyence.co.uk/")
                || url.starts_with("https://www.keyence.com/")
        }
        "深视智能" => url.starts_with("https://www.cnsszn.com/"),
        "海康机器人" => url.starts_with("https://www.hikrobotics.com/"),
        _ => false,
    };
    if !manufacturer_site {
        return false;
    }
    if r.state == State::Missing {
        h.specs
            .insert("profileSpecStatus".into(), json!("完整几何待核"));
        h.specs.insert("profileSpecNote".into(), json!(r.note));
        return true;
    }
    if r.state == State::Verified || h.model == "Gocator 2610" {
        let geometry = [
            ("referenceDistanceMm", r.reference),
            ("zMeasurementRangeMm", r.range),
            ("xFovNearMm", r.fov_near),
            ("xFovReferenceMm", r.fov_reference),
            ("xFovFarMm", r.fov_far),
            ("workingDistanceMinMm", r.near),
            ("workingDistanceMaxMm", r.far),
        ];
        // 历史版本把 LMI 的 CD 当成参考距离，并将两端视场平均。仅识别原始数值组合。
        if lmi && !corrected_2300 {
            let cd = if h.model == "Gocator 2610" {
                Some(19.5)
            } else {
                r.near
            };
            let avg = if h.model == "Gocator 6310" {
                Some(14.) // 旧目录将两端均值 13.95 取整。
            } else if h.model == "Gocator 2715" {
                Some(16.)
            } else {
                r.fov_near.zip(r.fov_far).map(|(a, b)| (a + b) * 0.5)
            };
            if h.number("referenceDistanceMm") != cd
                || h.number("xFovReferenceMm")
                    .zip(avg)
                    .is_none_or(|(x, y)| (x - y).abs() > 1e-6)
            {
                return false;
            }
        }
        for (key, expected) in geometry {
            if let Some(old) = h.number(key) {
                if Some(old) == expected
                    || lmi
                        && !corrected_2300
                        && matches!(key, "referenceDistanceMm" | "xFovReferenceMm")
                {
                    continue;
                }
                if key == "zMeasurementRangeMm"
                    && ((h.model == "LJ-X8400" && old == 315.)
                        || (h.model == "SRI71600"
                            && old == 1470.
                            && h.specs
                                .get("dataCorrection")
                                .is_some_and(|v| v["id"] == "sincevision-sri71600-20260928")))
                {
                    continue;
                }
                return false;
            }
        }
        for (key, value) in geometry {
            if let Some(v) = value {
                if h.number(key) != Some(v) {
                    h.specs.insert(key.into(), json!(v));
                }
            } else if lmi && matches!(key, "referenceDistanceMm" | "xFovReferenceMm") {
                h.specs.remove(key);
            }
        }
        if lmi && !corrected_2300 {
            h.specs.insert(
                "geometryCorrectionNote".into(),
                json!("CD 为近端距离，远端距离按 CD 加量程计算。未公布参考截面，不取两端平均值。"),
            );
            if let Some(min) = r.fov_near.filter(|_| r.near.is_some()) {
                h.specs.entry("xFovMinMm").or_insert(json!(min));
            }
        }
        if h.model == "SRI71600" {
            h.specs.insert(
                "dataCorrectionNote".into(),
                json!("当前中英文原厂规格均为 1530 mm，已撤销旧版 1470 mm 校正。"),
            );
        }
    }
    if h.model == "SR71600" {
        h.specs.insert(
            "specConflictNote".into(),
            json!("原厂中英文资料的量程与视场存在差异，暂不使用相关几何值计算，请确认规格版本。"),
        );
    }
    if r.state == State::Conflict {
        // 仅隔离有矛盾的旧目录值。原文件、用户导入和保存快照不回写。
        let disputed: &[(&str, f64)] = match h.model.as_str() {
            "SR5320" => &[("zMeasurementRangeMm", 510.)],
            "SR9041" => &[("zMeasurementRangeMm", 8.2)],
            "SRI5340R-P" => &[("xFovNearMm", 365.)],
            "SRI7400" => &[
                ("zMeasurementRangeMm", 339.),
                ("xFovNearMm", 146.),
                ("xFovReferenceMm", 195.),
                ("xFovFarMm", 300.),
            ],
            _ => &[],
        };
        for &(key, old) in disputed {
            if h.number(key) == Some(old) {
                h.specs.remove(key);
            }
        }
    }
    h.specs.insert(
        "profileSpecStatus".into(),
        json!(if r.state == State::Conflict {
            "几何规格待确认"
        } else {
            "已核对公开几何项"
        }),
    );
    let note = if r.state == State::Conflict {
        format!("原厂资料存在差异，需确认版本。{}", r.note)
    } else {
        r.note.clone()
    };
    if !note.is_empty() {
        h.specs.insert("profileSpecNote".into(), json!(note));
    }
    h.specs.insert("profileSpecSource".into(), json!(r.source));
    controller_notes(h);
    true
}
