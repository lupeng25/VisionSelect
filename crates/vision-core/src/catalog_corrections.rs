use crate::model::{Hardware, Kind};
use serde_json::json;
use std::{borrow::Cow, collections::HashMap, sync::LazyLock};

const GOCATOR_SOURCE: &str =
    "https://lmi3d.com/wp-content/uploads/2025/05/DATASHEET_Gocator_2300_US_WEB.pdf";
const GOCATOR_LASER_SOURCE: &str = "https://am.lmi3d.com/manuals/gopxl/gopxl-1.1/LMILaserLineProfiler/Content/Specs/G2/Gocator2300Series/Gocator2300Series.htm?TocPath=Specifications%7CSensors%7CGocator+2300+Series%7C_____0";
const COOLENS_SOURCE: &str = "https://www.coolens.cn/upfile/2025070753032153.pdf";

static MVOTEM_LIGHT_SOURCES: LazyLock<HashMap<String, [String; 3]>> = LazyLock::new(|| {
    let mut sources = HashMap::new();
    let mut reader = csv::Reader::from_reader(
        include_str!("../../../resources/data/mvotem_light_sources_20260928.csv").as_bytes(),
    );
    for row in reader.records() {
        let row = row.expect("内置慕藤光光源来源表必须是有效 CSV");
        sources.insert(
            row[0].to_owned(),
            [row[1].to_owned(), row[2].to_owned(), row[3].to_owned()],
        );
    }
    sources
});

static COOLENS_SERIES_SOURCES: LazyLock<HashMap<String, [String; 2]>> = LazyLock::new(|| {
    let mut sources = HashMap::new();
    let mut reader = csv::Reader::from_reader(
        include_str!("../../../resources/data/coolens_lens_series_sources_20260928.csv").as_bytes(),
    );
    for row in reader.records() {
        let row = row.expect("内置视清系列来源表必须是有效 CSV");
        sources.insert(row[0].to_owned(), [row[1].to_owned(), row[2].to_owned()]);
    }
    sources
});

static DAHENG_CAMERA_SOURCES: LazyLock<HashMap<String, [String; 2]>> = LazyLock::new(|| {
    let mut sources = HashMap::new();
    let mut reader = csv::Reader::from_reader(
        include_str!("../../../resources/data/daheng_camera_sources_20260928.csv").as_bytes(),
    );
    for row in reader.records() {
        let row = row.expect("内置大恒相机来源表必须是有效 CSV");
        sources.insert(row[0].to_owned(), [row[1].to_owned(), row[2].to_owned()]);
    }
    sources
});

struct DahengDbVerification {
    legacy: String,
    field: String,
    verified: String,
    official_value: String,
    source_url: String,
}

static DAHENG_DB_VERIFICATIONS: LazyLock<HashMap<String, DahengDbVerification>> =
    LazyLock::new(|| {
        let mut values = HashMap::new();
        let mut reader = csv::Reader::from_reader(
            include_str!("../../../resources/data/daheng_legacy_db_verified_20260928.csv")
                .as_bytes(),
        );
        for row in reader.records() {
            let row = row.expect("内置大恒 dB 核对表必须是有效 CSV");
            values.insert(
                row[0].to_owned(),
                DahengDbVerification {
                    legacy: row[1].to_owned(),
                    field: row[2].to_owned(),
                    verified: row[3].to_owned(),
                    official_value: row[5].to_owned(),
                    source_url: row[6].to_owned(),
                },
            );
        }
        values
    });

static HIKROBOT_CAMERA_SOURCES: LazyLock<HashMap<String, [String; 4]>> = LazyLock::new(|| {
    let mut sources = HashMap::new();
    let mut reader = csv::Reader::from_reader(
        include_str!("../../../resources/data/hikrobot_camera_sources_20260928.csv").as_bytes(),
    );
    for row in reader.records() {
        let row = row.expect("内置海康相机来源表必须是有效 CSV");
        sources.insert(
            row[0].to_owned(),
            [
                row[1].to_owned(),
                row[2].to_owned(),
                row[3].to_owned(),
                row[4].to_owned(),
            ],
        );
    }
    sources
});

static HIKROBOT_LENS_SOURCES: LazyLock<HashMap<String, [String; 4]>> = LazyLock::new(|| {
    let mut sources = HashMap::new();
    let mut reader = csv::Reader::from_reader(
        include_str!("../../../resources/data/hikrobot_lens_sources_20260928.csv").as_bytes(),
    );
    for row in reader.records() {
        let row = row.expect("内置海康镜头来源表必须是有效 CSV");
        sources.insert(
            row[0].to_owned(),
            [
                row[1].to_owned(),
                row[2].to_owned(),
                row[3].to_owned(),
                row[4].to_owned(),
            ],
        );
    }
    sources
});

static HIKROBOT_3D_SOURCES: LazyLock<HashMap<String, [String; 4]>> = LazyLock::new(|| {
    let mut sources = HashMap::new();
    let mut reader = csv::Reader::from_reader(
        include_str!("../../../resources/data/hikrobot_3d_sources_20260928.csv").as_bytes(),
    );
    for row in reader.records() {
        let row = row.expect("内置海康 3D 来源表必须是有效 CSV");
        sources.insert(
            row[0].to_owned(),
            [
                row[1].to_owned(),
                row[2].to_owned(),
                row[3].to_owned(),
                row[4].to_owned(),
            ],
        );
    }
    sources
});

static SINCEVISION_SOURCES: LazyLock<HashMap<String, [String; 3]>> = LazyLock::new(|| {
    let mut sources = HashMap::new();
    let mut reader = csv::Reader::from_reader(
        include_str!("../../../resources/data/sincevision_source_verification_20260928.csv")
            .as_bytes(),
    );
    for row in reader.records() {
        let row = row.expect("内置深视 3D 来源核对表必须是有效 CSV");
        sources.insert(
            row[0].to_owned(),
            [row[1].to_owned(), row[3].to_owned(), row[4].to_owned()],
        );
    }
    sources
});

/// 修正已核实的内置旧记录，并隔离同批次的未核实字段；保留原文件和方案快照。
pub fn apply(item: &mut Hardware) -> bool {
    if item.origin != "内置资料" {
        return false;
    }
    let corrected = match item.kind {
        Kind::Camera => correct_camera(item),
        Kind::Lens => correct_lens(item),
        Kind::ThreeD => correct_gocator(item) || correct_sincevision(item),
        Kind::Light => correct_light(item),
    };
    correct_provenance(item) || corrected
}

fn correct_provenance(item: &mut Hardware) -> bool {
    if item.kind == Kind::ThreeD
        && item.manufacturer == "深视智能"
        && item.text("source_status").is_empty()
        && let Some([url, page_model, status]) = SINCEVISION_SOURCES.get(&item.model)
        && item.text("sourceUrl") == *url
    {
        let note = match status.as_str() {
            "型号页匹配" => "当前原厂页面的型号一致；仅已对照字段获得核实",
            "链接指向其他型号" => {
                "现有来源链接指向其他型号，库内规格待重新取得对应型号资料"
            }
            "无本型号规格表" => "现有链接未给出本型号规格表，库内规格待核",
            _ => "本次访问原厂链接失败，来源与规格待重新核对",
        };
        item.specs.insert("source_status".into(), json!(note));
        if !page_model.is_empty() && status == "链接指向其他型号" {
            item.specs
                .insert("source_page_model".into(), json!(page_model));
        }
        return true;
    }
    if item.kind == Kind::Camera
        && item.manufacturer == "COE"
        && item.model == "COE-013-M-USB-040-IR-C"
        && item.text("status").is_empty()
    {
        item.specs.insert("status".into(), json!("在售状态待核"));
        return true;
    }
    if item.kind == Kind::ThreeD
        && item.manufacturer == "海康机器人"
        && item.text("sourceUrl").contains("/Api/")
        && let Some([url, checked_at, status, official_id]) = HIKROBOT_3D_SOURCES.get(&item.model)
    {
        let list_url = item.text("sourceUrl");
        item.specs
            .insert("catalog_list_url".into(), json!(list_url));
        item.specs.insert("sourceUrl".into(), json!(url));
        item.specs.insert("sourceDate".into(), json!(checked_at));
        item.specs
            .insert("official_product_id".into(), json!(official_id));
        if status == "Available" {
            item.specs
                .insert("status".into(), json!("在售（原厂目录）"));
        }
        item.specs.insert(
            "source_status".into(),
            json!("原厂逐型号页已定位；历史参数仍须逐项核对"),
        );
        return true;
    }
    if item.kind == Kind::ThreeD
        && item.manufacturer == "海康机器人"
        && item.text("sourceUrl").contains("/Api/")
        && item.text("source_status").is_empty()
    {
        item.specs.insert(
            "source_status".into(),
            json!("官网列表接口；型号已收录，规格仍待逐型号核对"),
        );
        return true;
    }
    let mut changed = false;
    if item.kind == Kind::Camera
        && item.manufacturer == "Hikrobot"
        && item.text("source_url").is_empty()
        && let Some([url, checked_at, status, official_id]) =
            HIKROBOT_CAMERA_SOURCES.get(&item.model)
    {
        item.specs.insert("source_url".into(), json!(url));
        item.specs.insert("source_date".into(), json!(checked_at));
        item.specs
            .insert("official_product_id".into(), json!(official_id));
        let product_status = match status.as_str() {
            "Available" => "在售（原厂目录）",
            "Delisting Preparation" => "退市准备中（原厂目录）",
            _ => "原厂状态待核",
        };
        item.specs.insert("status".into(), json!(product_status));
        item.specs.insert(
            "source_status".into(),
            json!("原厂型号页已定位；库内历史参数仍须逐字段核对"),
        );
        changed = true;
    }
    if item.kind == Kind::Lens
        && item.manufacturer == "Hikrobot"
        && item.text("source_url").is_empty()
        && let Some([url, checked_at, status, official_id]) = HIKROBOT_LENS_SOURCES.get(&item.model)
    {
        item.specs.insert("source_url".into(), json!(url));
        item.specs.insert("source_date".into(), json!(checked_at));
        item.specs
            .insert("official_product_id".into(), json!(official_id));
        let product_status = match status.as_str() {
            "Available" => "在售（原厂目录）",
            "Delisting Preparation" => "退市准备中（原厂目录）",
            _ => "原厂状态待核",
        };
        item.specs.insert("status".into(), json!(product_status));
        item.specs.insert(
            "source_status".into(),
            json!("原厂型号页已定位；库内历史光学参数仍须逐字段核对"),
        );
        changed = true;
    }
    if item.kind == Kind::Camera
        && item.manufacturer == "Daheng Imaging"
        && item.text("source_url").is_empty()
        && let Some([url, checked_at]) = DAHENG_CAMERA_SOURCES.get(&item.model)
    {
        item.specs.insert("source_url".into(), json!(url));
        item.specs.insert("source_date".into(), json!(checked_at));
        item.specs.insert(
            "source_status".into(),
            json!("原厂型号页已定位；库内历史字段仍须按规格书逐项核对"),
        );
        changed = true;
    }
    if item.kind == Kind::Camera
        && item.manufacturer == "COE"
        && item.text("source_url").is_empty()
        && matches!(
            item.model.as_str(),
            "COE-023-M-USB-060-IR-C"
                | "COE-050-M-USB-070-IR-C"
                | "COE-089-M-USB-070-IR-C"
                | "COE-123-M-USB-090-IR-C"
                | "COE-200-M-USB-080-IR-C"
        )
    {
        item.specs.insert(
            "source_url".into(),
            json!(format!(
                "https://www.opto-e.com/en/products/coe-u-series/{}",
                item.model
            )),
        );
        item.specs.insert("source_date".into(), json!("2026-09-28"));
        item.specs.insert(
            "source_status".into(),
            json!("原厂型号页可查；COE-U 系列含停产型号，本型号在售状态待确认"),
        );
        item.specs.insert("status".into(), json!("在售状态待核"));
        changed = true;
    }
    if item.kind == Kind::Lens
        && item.manufacturer == "COOLENS"
        && item.text("catalog_list_url").is_empty()
        && let Some([url, checked_at]) = COOLENS_SERIES_SOURCES.get(&item.model)
    {
        item.specs.insert("catalog_list_url".into(), json!(url));
        item.specs
            .insert("catalog_list_checked_at".into(), json!(checked_at));
        changed = true;
    }
    if item.kind == Kind::Camera
        && item.manufacturer == "Hikrobot"
        && matches!(
            item.model.as_str(),
            "MV-CH650-90YC-F-NN" | "MV-CS060-10UC-PRO"
        )
        && !item.text("source_status").contains("Type 与 Mono")
    {
        item.specs.insert(
            "source_status".into(),
            json!("原厂配置接口的 Type 与 Mono 字段对色彩模式描述不一致；库内 Color 值须按规格书复核。"),
        );
        changed = true;
    }
    if item.kind == Kind::Lens
        && item.manufacturer == "Hikrobot"
        && item.model == "LF5545M-M72"
        && !item.text("source_status").contains("配置表 Model")
    {
        item.specs.insert(
            "source_status".into(),
            json!("原厂目录列 LF5545M-M72，配置表 Model 却为 LF2528M-F；焦距和像圈与目录相符，其余字段待规格书确认。"),
        );
        changed = true;
    }
    if !item.text("source_url").is_empty() || !item.text("sourceUrl").is_empty() {
        return changed;
    }
    if item.kind == Kind::Lens
        && item.manufacturer == "Daheng Imaging"
        && let Some(url) = item
            .text("notes")
            .split_whitespace()
            .find(|part| part.starts_with("https://en.daheng-imaging.com/"))
            .map(str::to_owned)
    {
        item.specs.insert("source_url".into(), json!(url));
        return true;
    }
    if matches!(item.kind, Kind::Camera | Kind::Lens) && item.text("source_status").is_empty() {
        let note = if item.kind == Kind::Lens && item.manufacturer == "COOLENS" {
            "仅有原厂系列目录页；待逐型号官网规格书核对"
        } else if item.kind == Kind::Camera && item.manufacturer == "Daheng Imaging" {
            "本次原厂在线目录未定位；型号状态与规格待核"
        } else {
            "待逐型号官网核对；现有参数仅供初步选型"
        };
        item.specs.insert("source_status".into(), json!(note));
        return true;
    }
    changed
}

fn correct_light(item: &mut Hardware) -> bool {
    let mut changed = false;
    if item.text("wavelength_nm") == "0" && item.text("wavelength_status").is_empty() {
        let status = if item.text("color") == "White" {
            "白光，不适用单一标称波长"
        } else {
            "多色配置，按实际点亮通道核对波长"
        };
        item.specs.remove("wavelength_nm");
        item.specs.insert("wavelength_status".into(), json!(status));
        changed = true;
    }
    if item.manufacturer == "CST"
        && item.text("color") == "White"
        && item.text("wavelength_nm") == "475"
        && matches!(
            item.model.as_str(),
            "CST-2LPG300-W-TS" | "CST-2SBS8228-W/B" | "CST-2SBS10238-W/B"
        )
    {
        let old_wavelength = item.specs.remove("wavelength_nm").unwrap();
        item.specs
            .insert("unverifiedCatalogWavelengthNm".into(), old_wavelength);
        item.specs.insert(
            "wavelength_status".into(),
            json!("白光或白/蓝配置不能用 475 nm 作为唯一波长；目录给出的 465–475 nm 须按实际通道确认。"),
        );
        changed = true;
    }
    if item.manufacturer == "CST"
        && item.model == "CST-CULPG450-IR850"
        && item.text("wavelength_nm") == "630"
    {
        let old_wavelength = item.specs.remove("wavelength_nm").unwrap();
        item.specs
            .insert("unverifiedCatalogWavelengthNm".into(), old_wavelength);
        item.specs.insert(
            "wavelength_status".into(),
            json!(
                "型号含 IR850，原厂页标红外光，却同时写 620–630 nm；官方资料自相矛盾，待原厂确认。"
            ),
        );
        item.specs.insert(
            "source_url".into(),
            json!("https://www.cstmv.com/show/1851.html"),
        );
        changed = true;
    }
    if item.manufacturer == "慕藤光"
        && item.text("source_url").is_empty()
        && let Some([url, date, content_id]) = MVOTEM_LIGHT_SOURCES.get(&item.model)
    {
        item.specs.insert("source_url".into(), json!(url));
        item.specs.insert("source_date".into(), json!(date));
        item.specs
            .insert("source_content_id".into(), json!(content_id));
        changed = true;
    }
    changed
}

fn correct_camera(item: &mut Hardware) -> bool {
    if item.manufacturer != "Daheng Imaging"
        || !item.text("dynamic_range_source").is_empty()
        || !item.text("dataCorrection").is_empty()
    {
        return false;
    }
    // 仅当型号和旧数值同时匹配核对表时采用逐型号结果；未核实的仍隔离。
    let Some(original) = item.specs.get("dynamic_range_db").cloned() else {
        return false;
    };
    let value = item.text("dynamic_range_db");
    if value.trim().is_empty() {
        return false;
    }
    if let Some(verification) = DAHENG_DB_VERIFICATIONS
        .get(&item.model)
        .filter(|verified| verified.legacy == value)
    {
        if verification.field == "signal_noise_ratio_db" {
            item.specs.remove("dynamic_range_db");
            item.specs
                .insert("signal_noise_ratio_db".into(), json!(verification.verified));
            if verification.official_value.contains(':') {
                item.specs.insert(
                    "signal_noise_ratio_condition".into(),
                    json!(verification.official_value),
                );
            }
            let note = if verification.legacy == verification.verified {
                "原厂型号页将此值标为信噪比，并非动态范围；已按原厂字段重新标注。"
            } else {
                "原厂型号页将此值标为信噪比，且原数值不一致；已按原厂数值和字段修正。"
            };
            item.specs.insert("dataCorrectionNote".into(), json!(note));
        } else if verification.field == "dynamic_range_db" {
            item.specs
                .insert("dynamic_range_db".into(), json!(verification.verified));
            item.specs.insert(
                "dataCorrectionNote".into(),
                json!("原厂型号页明确标为动态范围；保留该已核实数值。"),
            );
        } else {
            return false;
        }
        item.specs.insert(
            "dataCorrectionSource".into(),
            json!(verification.source_url),
        );
        item.specs.insert(
            "dataCorrection".into(),
            json!({"id":"daheng-db-page-20260928","originalDynamicRangeDb":original,"verifiedField":verification.field,"verifiedDb":verification.verified}),
        );
    } else {
        item.specs.remove("dynamic_range_db");
        item.specs
            .insert("unverifiedLegacyDb".into(), original.clone());
        item.specs.insert(
            "dataCorrectionNote".into(),
            json!("历史目录 dB 数值的原始字段尚未逐型号确认，暂不作为动态范围或信噪比使用。"),
        );
        item.specs.insert(
            "dataCorrection".into(),
            json!({"id":"daheng-db-unverified-20260928","originalDynamicRangeDb":original}),
        );
    }
    true
}

fn correct_lens(item: &mut Hardware) -> bool {
    if item.manufacturer != "COOLENS"
        || item.model != "APO-DTJCA25M-2C-110-G"
        || !item.text("telecentricitySource").is_empty()
        || item.text("telecentricity_deg") != "0.1"
        || item.number("pmag") != Some(2.)
        || item.number("nominal_wd_mm") != Some(110.)
    {
        return false;
    }
    item.specs
        .insert("telecentricity_deg".into(), json!("0.06"));
    item.specs.insert(
        "dataCorrectionNote".into(),
        json!("官网规格书给出物方远心度最大 0.06°；景深 0.17–0.44 mm 与像方最佳 F/# 8.4–22 为条件范围，未填入单值字段。"),
    );
    item.specs
        .insert("dataCorrectionSource".into(), json!(COOLENS_SOURCE));
    item.specs
        .insert("source_url".into(), json!(COOLENS_SOURCE));
    item.specs.insert(
        "dataCorrection".into(),
        json!({"id":"coolens-2c-telecentricity-20260926","originalTelecentricityDeg":"0.1"}),
    );
    true
}

fn correct_gocator(item: &mut Hardware) -> bool {
    if item.manufacturer != "LMI" || item.text("sourceUrl") != GOCATOR_SOURCE {
        return false;
    }
    if item.model == "Gocator 2390" {
        if item.text("status") != "未能官网确认"
            || !item.text("laserVariantSource").is_empty()
            || item.text("lightSource") != "蓝色激光"
            || item.number("wavelengthNm") != Some(405.)
        {
            return false;
        }
        let original = json!({
            "lightSource":item.specs.remove("lightSource"),
            "wavelengthNm":item.specs.remove("wavelengthNm"),
        });
        item.specs.insert(
            "laserCorrectionNote".into(),
            json!("当前 LMI 2300 系列规格表未列出此型号；原 405 nm 蓝光声明没有可核实依据，暂不用于选型。"),
        );
        item.specs
            .insert("laserCorrectionSource".into(), json!(GOCATOR_LASER_SOURCE));
        item.specs.insert(
            "laserCorrection".into(),
            json!({"id":"lmi-2390-unverified-laser-20260926","original":original}),
        );
        return true;
    }
    // 原厂数据表第 2 页：型号、CD、MR、近端 FOV、远端 FOV，单位均为 mm。
    let (cd, range, near, far) = match item.model.as_str() {
        "Gocator 2320" => (40., 25., 18., 26.),
        "Gocator 2330" => (90., 80., 47., 85.),
        "Gocator 2340" => (190., 210., 96., 194.),
        "Gocator 2350" => (300., 400., 158., 365.),
        "Gocator 2370" => (400., 500., 308., 687.),
        "Gocator 2375" => (650., 1350., 324., 1010.),
        "Gocator 2380" => (350., 800., 390., 1260.),
        _ => return false,
    };
    // 同时匹配旧错误形状，避免覆盖用户修改过的几何规格或后续更新的资料。
    let old_geometry = !item.specs.contains_key("workingDistanceMinMm")
        && !item.specs.contains_key("workingDistanceMaxMm")
        && [
            ("referenceDistanceMm", cd),
            ("zMeasurementRangeMm", range),
            ("xFovNearMm", near),
            ("xFovFarMm", far),
            ("xFovReferenceMm", (near + far) / 2.),
        ]
        .iter()
        .all(|(key, value)| item.number(key) == Some(*value));
    let corrected_geometry = item.specs.contains_key("geometryCorrection")
        && item.number("workingDistanceMinMm") == Some(cd)
        && item.number("workingDistanceMaxMm") == Some(cd + range);
    if !old_geometry && !corrected_geometry {
        return false;
    }
    let mut changed = false;
    if !item.specs.contains_key("xFovMinMm")
        && item.number("xFovNearMm") == Some(near)
        && item.number("xFovFarMm") == Some(far)
    {
        item.specs.insert("xFovMinMm".into(), json!(near));
        changed = true;
    }
    if old_geometry {
        let original = json!({
            "referenceDistanceMm":item.specs.remove("referenceDistanceMm"),
            "xFovReferenceMm":item.specs.remove("xFovReferenceMm"),
        });
        item.specs.insert("workingDistanceMinMm".into(), json!(cd));
        item.specs
            .insert("workingDistanceMaxMm".into(), json!(cd + range));
        item.specs.insert(
            "geometryCorrection".into(),
            json!({"id":"lmi-2300-cd-fov-20260926","original":original}),
        );
        item.specs.insert(
            "geometryCorrectionNote".into(),
            json!("已按原厂规格表校正：CD 对应近端视场，远端距离为 CD + MR；撤销无依据的参考截面均值。原始资料保留。"),
        );
        item.specs
            .insert("geometryCorrectionSource".into(), json!(GOCATOR_SOURCE));
        changed = true;
    }
    if item.text("laserVariantSource").is_empty()
        && item.text("lightSource") == "蓝色激光"
        && item.number("wavelengthNm") == Some(405.)
    {
        let original = json!({
            "lightSource":item.specs.insert("lightSource".into(), json!("红色激光（标准配置）")),
            "wavelengthNm":item.specs.insert("wavelengthNm".into(), json!(660)),
        });
        item.specs.insert(
            "laserCorrectionNote".into(),
            json!("LMI 官方表规定未另行注明的标准配置为 660 nm；2375 道路应用型另有 808 nm 近红外，定制配置须核对完整订货号。"),
        );
        item.specs
            .insert("laserCorrectionSource".into(), json!(GOCATOR_LASER_SOURCE));
        item.specs.insert(
            "laserCorrection".into(),
            json!({"id":"lmi-2300-standard-laser-20260926","original":original}),
        );
        changed = true;
    }
    changed
}

fn correct_sincevision(item: &mut Hardware) -> bool {
    if item.manufacturer != "深视智能" || !item.text("dataCorrection").is_empty() {
        return false;
    }
    match item.model.as_str() {
        "SR71600"
            if item.text("sourceUrl")
                == "https://www.cnsszn.com/industrial-sensors/3d-laser-profiler/sr-series/sr7000/103"
                && item.number("referenceDistanceMm") == Some(1600.)
                && item.number("zMeasurementRangeMm") == Some(1500.)
                && item.number("xFovNearMm") == Some(1000.)
                && item.number("xFovReferenceMm") == Some(1600.)
                && item.number("xFovFarMm") == Some(1600.) =>
        {
            let mut original = serde_json::Map::new();
            for field in [
                "referenceDistanceMm",
                "zMeasurementRangeMm",
                "xFovNearMm",
                "xFovReferenceMm",
                "xFovFarMm",
            ] {
                original.insert(field.into(), item.specs.remove(field).unwrap());
            }
            item.specs.insert(
                "specConflictNote".into(),
                json!("库内几何与当前原厂规格不符；原厂页头 X 视场 750–2000 mm，而规格表为 700/1100/2500 mm。暂不使用相关几何值计算，待原厂规格书或版本答复。"),
            );
            item.specs
                .insert("specConflictSource".into(), json!(item.text("sourceUrl")));
            item.specs.insert(
                "dataCorrection".into(),
                json!({"id":"sincevision-sr71600-conflict-20260928","original":original}),
            );
            true
        }
        "SRI5340R-P"
            if item.text("sourceUrl")
                == "https://www.cnsszn.com/industrial-sensors/3d-laser-profiler/sri-series/sri5000/384"
                && item.number("zMeasurementRangeMm") == Some(7.5)
                && item.number("profilePoints") == Some(180.) =>
        {
            let original = json!({
                "zMeasurementRangeMm": item.specs.insert("zMeasurementRangeMm".into(), json!(410)),
                "profilePoints": item.specs.insert("profilePoints".into(), json!(3200)),
            });
            item.specs.insert(
                "dataCorrectionNote".into(),
                json!("原厂逐型号页给出 Z 高度 410 mm、轮廓点数 3200；旧值 7.5 mm、180 点与官网不符，已修正。"),
            );
            item.specs
                .insert("dataCorrectionSource".into(), json!(item.text("sourceUrl")));
            item.specs.insert(
                "dataCorrection".into(),
                json!({"id":"sincevision-sri5340r-20260928","original":original}),
            );
            true
        }
        "SRI71600"
            if item.text("sourceUrl")
                == "https://www.cnsszn.com/industrial-sensors/3d-laser-profiler/sri-series/sri7000/133"
                && item.number("zMeasurementRangeMm") == Some(1530.) =>
        {
            let original = item.specs.insert("zMeasurementRangeMm".into(), json!(1470));
            item.specs.insert(
                "dataCorrectionNote".into(),
                json!("原厂逐型号页 Z 高度为 1470 mm；旧值 1530 mm 已修正。"),
            );
            item.specs
                .insert("dataCorrectionSource".into(), json!(item.text("sourceUrl")));
            item.specs.insert(
                "dataCorrection".into(),
                json!({"id":"sincevision-sri71600-20260928","originalZMeasurementRangeMm":original}),
            );
            true
        }
        "SR8060H"
            if item.text("sourceUrl")
                == "https://www.cnsszn.com/industrial-sensors/3d-laser-profiler/sr-series/sr8000/115"
                && item.number("profilePoints") == Some(3200.)
                && item.number("profileDataIntervalUm") == Some(12.)
                && item.number("xFovReferenceMm") == Some(13.) =>
        {
            let original = item.specs.remove("profileDataIntervalUm");
            item.specs.insert(
                "specConflictNote".into(),
                json!("原厂页同时列 13 mm X 视场、3200 点、12 μm 数据间隔，未说明这些值的适用模式；12 μm 暂不作为计算用间隔。"),
            );
            item.specs
                .insert("specConflictSource".into(), json!(item.text("sourceUrl")));
            item.specs.insert(
                "dataCorrection".into(),
                json!({"id":"sincevision-sr8060h-spacing-20260928","originalProfileDataIntervalUm":original}),
            );
            true
        }
        _ => false,
    }
}

pub fn corrected(item: &Hardware) -> Cow<'_, Hardware> {
    let mut corrected = item.clone();
    if apply(&mut corrected) {
        Cow::Owned(corrected)
    } else {
        Cow::Borrowed(item)
    }
}
