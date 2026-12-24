use crate::{
    Result,
    model::{Hardware, Kind},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Range {
    pub min: Option<f64>,
    pub max: Option<f64>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Filters {
    pub choices: BTreeMap<String, Option<String>>,
    pub ranges: BTreeMap<String, Range>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Control {
    Choice,
    Range,
}

#[derive(Debug, Serialize)]
pub struct Choice {
    pub value: Option<String>,
    pub label: String,
    pub count: usize,
}

#[derive(Debug, Serialize)]
pub struct Definition {
    pub key: &'static str,
    pub label: &'static str,
    pub unit: &'static str,
    pub control: Control,
    pub primary: bool,
    pub options: Vec<Choice>,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub known_count: usize,
    #[serde(skip)]
    choices: BTreeMap<String, (String, Vec<usize>)>,
    #[serde(skip)]
    missing: Vec<usize>,
    #[serde(skip)]
    numbers: Vec<f64>,
}

impl Definition {
    fn new(
        key: &'static str,
        label: &'static str,
        unit: &'static str,
        control: Control,
        primary: bool,
    ) -> Self {
        Self {
            key,
            label,
            unit,
            control,
            primary,
            options: vec![],
            min: None,
            max: None,
            known_count: 0,
            choices: BTreeMap::new(),
            missing: Vec::new(),
            numbers: Vec::new(),
        }
    }
    pub fn observe(&mut self, item: &Hardware) {
        match self.control {
            Control::Range => {
                // 行号与资料库顺序一致。缺失值不参与任何有效范围。
                let value = numeric(item, self.key);
                self.numbers.push(value.unwrap_or(f64::NAN));
                if let Some(value) = value {
                    self.min = Some(self.min.map_or(value, |v| v.min(value)));
                    self.max = Some(self.max.map_or(value, |v| v.max(value)));
                    self.known_count += 1;
                }
            }
            Control::Choice => {
                let row = self.missing.len() + self.known_count;
                let values = choices(item, self.key);
                if values.is_empty() {
                    self.missing.push(row);
                } else {
                    self.known_count += 1;
                }
                for (key, label) in values {
                    self.choices
                        .entry(key)
                        .or_insert_with(|| (label, Vec::new()))
                        .1
                        .push(row);
                }
            }
        }
    }
    pub fn finish(&mut self) {
        self.options = self
            .choices
            .iter()
            .map(|(value, (label, rows))| Choice {
                value: Some(value.clone()),
                label: label.clone(),
                count: rows.len(),
            })
            .collect();
        if !self.missing.is_empty() {
            self.options.push(Choice {
                value: None,
                label: "未公开".into(),
                count: self.missing.len(),
            });
        }
    }
}

pub fn definitions(kind: Kind) -> Vec<Definition> {
    use Control::*;
    let fields = match kind {
        Kind::Camera => vec![
            ("interface", "相机接口", "", Choice, true),
            ("color_mode", "色彩类型", "", Choice, true),
            ("megapixels", "有效像素", "MP", Range, true),
            ("max_fps", "最高帧率", "fps", Range, true),
            ("shutter_type", "快门类型", "", Choice, false),
            ("sensor_format", "传感器规格", "", Choice, false),
            ("lens_mount", "镜头接口", "", Choice, false),
            ("resolution_x", "水平有效像素", "px", Range, false),
            ("resolution_y", "垂直有效像素", "px", Range, false),
            ("pixel_size_um", "像元尺寸", "μm", Range, false),
            ("bit_depth", "传感器位深", "bit", Range, false),
        ],
        Kind::Lens => vec![
            ("lens_type", "镜头类型", "", Choice, true),
            ("lens_mount", "镜头接口", "", Choice, true),
            ("focal_length_mm", "焦距", "mm", Range, true),
            ("pmag", "远心倍率", "×", Range, true),
            ("image_circle_mm", "像圈直径", "mm", Range, false),
            (
                "usable_diagonal_mm",
                "可覆盖传感器对角线",
                "mm",
                Range,
                false,
            ),
            ("optical_family", "镜头计算模型", "", Choice, false),
            (
                "max_sensor_diagonal_mm",
                "适配靶面对角线",
                "mm",
                Range,
                false,
            ),
            ("min_wd_mm", "最小工作距离", "mm", Range, false),
            ("nominal_wd_mm", "标称工作距离", "mm", Range, false),
            ("f_number", "光圈 F 值", "", Range, false),
            ("coaxial_illumination", "同轴照明", "", Choice, false),
        ],
        Kind::Light => vec![
            ("light_type", "光源形态", "", Choice, true),
            ("color", "光源颜色", "", Choice, true),
            ("active_width_mm", "发光宽度", "mm", Range, true),
            ("active_height_mm", "发光高度", "mm", Range, true),
            ("mode", "工作模式", "", Choice, false),
            ("wavelength_nm", "波长", "nm", Range, false),
        ],
        Kind::ThreeD => vec![
            ("technology", "技术路线", "", Choice, true),
            ("interfaces", "设备接口", "", Choice, true),
            ("scanRateMaxHz", "最高扫描频率", "Hz", Range, true),
            ("zMeasurementRangeMm", "Z 量程", "mm", Range, true),
            ("profileDataIntervalUm", "轮廓采样间隔", "μm", Range, false),
            ("zRepeatabilityUm", "Z 重复精度", "μm", Range, false),
            ("xFovReferenceMm", "参考 X 视场", "mm", Range, false),
            ("workingDistanceMinMm", "最小工作距离", "mm", Range, false),
            ("workingDistanceMaxMm", "最大工作距离", "mm", Range, false),
            ("supportsEncoder", "编码器支持", "", Choice, false),
        ],
    };
    fields
        .into_iter()
        .map(|(key, label, unit, control, primary)| {
            Definition::new(key, label, unit, control, primary)
        })
        .collect()
}

impl Filters {
    pub fn parse(payload: &Value, schema: &[Definition]) -> Result<Self> {
        let mut filters: Self = if payload.is_null() {
            Self::default()
        } else {
            serde_json::from_value(payload.clone()).map_err(|e| format!("筛选条件格式无效：{e}"))?
        };
        for (key, value) in &mut filters.choices {
            let definition = schema
                .iter()
                .find(|d| d.key == key && d.control == Control::Choice)
                .ok_or_else(|| format!("当前分类不支持枚举筛选：{key}"))?;
            if let Some(value) = value {
                if value.trim().is_empty() || value.len() > 2048 {
                    return Err(format!("{}筛选值无效", definition.label));
                }
                *value = canonical(key, value).0;
            }
        }
        for (key, range) in &filters.ranges {
            let definition = schema
                .iter()
                .find(|d| d.key == key && d.control == Control::Range)
                .ok_or_else(|| format!("当前分类不支持数值筛选：{key}"))?;
            if [range.min, range.max]
                .into_iter()
                .flatten()
                .any(|n| !n.is_finite() || !(0.0..=1e12).contains(&n))
            {
                return Err(format!("{}范围必须为有效的非负数", definition.label));
            }
            if range.min.zip(range.max).is_some_and(|(min, max)| min > max) {
                return Err(format!("{}下限不能大于上限", definition.label));
            }
        }
        Ok(filters)
    }

    // 厂家与枚举值各自保存有序行号。先取最小集合，再求交集，始终保持原分页顺序。
    // 只有 parse 校验过的字段才可进入这里。None 表示无需筛选，可直接截取整页。
    pub(crate) fn matching_rows(
        &self,
        schema: &[Definition],
        brand: Option<&[usize]>,
    ) -> Option<Vec<usize>> {
        let mut groups: Vec<&[usize]> = brand.into_iter().collect();
        let mut ranges = Vec::new();
        for field in schema {
            if let Some(choice) = self.choices.get(field.key) {
                groups.push(match choice {
                    None => &field.missing,
                    Some(key) => field
                        .choices
                        .get(key)
                        .map_or(&[][..], |(_, rows)| rows.as_slice()),
                });
            }
            if let Some(range) = self.ranges.get(field.key)
                && (range.min.is_some() || range.max.is_some())
            {
                ranges.push((&field.numbers, range));
            }
        }
        groups.sort_unstable_by_key(|rows| rows.len());
        let mut rows = if let Some((first, rest)) = groups.split_first() {
            let mut rows = first.to_vec();
            for &other in rest {
                let mut next = other.iter().peekable();
                rows.retain(|row| {
                    while next.next_if(|value| *value < row).is_some() {}
                    next.peek() == Some(&row)
                });
            }
            rows
        } else {
            let (values, _) = ranges.first()?;
            (0..values.len()).collect()
        };
        for (values, range) in ranges {
            let low = range.min.unwrap_or(f64::NEG_INFINITY);
            let high = range.max.unwrap_or(f64::INFINITY);
            rows.retain(|&row| values[row] >= low && values[row] <= high);
        }
        Some(rows)
    }
    pub fn matches(&self, item: &Hardware) -> bool {
        self.choices.iter().all(|(key, expected)| {
            let values = choices(item, key);
            match expected {
                Some(expected) => values.contains_key(expected),
                None => values.is_empty(),
            }
        }) && self.ranges.iter().all(|(key, range)| {
            if range.min.is_none() && range.max.is_none() {
                return true;
            }
            numeric(item, key).is_some_and(|n| {
                range.min.is_none_or(|min| n >= min) && range.max.is_none_or(|max| n <= max)
            })
        })
    }
}

fn numeric(item: &Hardware, key: &str) -> Option<f64> {
    if key == "usable_diagonal_mm" {
        return item.usable_diagonal();
    }
    if key == "megapixels" {
        return numeric(item, "resolution_x")
            .zip(numeric(item, "resolution_y"))
            .map(|(x, y)| x * y / 1e6)
            .filter(|v| v.is_finite());
    }
    item.number(key)
}

fn choices(item: &Hardware, key: &str) -> BTreeMap<String, String> {
    if key == "optical_family" {
        let kind = if item.telecentric() {
            ("telecentric", "远心系列")
        } else if canonical("lens_type", &item.text("lens_type")).0 == "fixed_focal" {
            ("fixed_focal", "定焦系列")
        } else {
            return BTreeMap::new();
        };
        return BTreeMap::from([(kind.0.into(), kind.1.into())]);
    }
    let Some(value) = item.specs.get(key) else {
        return BTreeMap::new();
    };
    if ["supportsEncoder", "coaxial_illumination"].contains(&key) {
        let flag = item.flag(key);
        return flag
            .map(|b| BTreeMap::from([(b.to_string(), if b { "支持" } else { "不支持" }.into())]))
            .unwrap_or_default();
    }
    let raw: Vec<&str> = match value {
        Value::String(s) => vec![s],
        Value::Array(values) => values.iter().filter_map(Value::as_str).collect(),
        _ => vec![],
    };
    let mut values = BTreeMap::new();
    for raw in raw {
        // 光源颜色可列出多个可选版本；接口数组则保留完整名称，不能拆开 I/O 或以太网规格中的斜杠。
        let tokens: Vec<_> = if key == "color" {
            raw.split(['/', ',', ';', '、', '，']).collect()
        } else {
            vec![raw]
        };
        for token in tokens {
            let (value, label) = canonical(key, token);
            if !value.is_empty() {
                values.insert(value, label);
            }
        }
    }
    values
}

pub(crate) fn canonical(key: &str, raw: &str) -> (String, String) {
    let raw = raw.trim();
    let value = if raw.contains(char::is_whitespace) {
        raw.split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase()
    } else {
        raw.to_lowercase()
    };
    if matches!(
        value.as_str(),
        "unknown" | "n/a" | "na" | "未公开" | "未标注" | "未知" | "待确认" | "-" | "--"
    ) {
        return (String::new(), String::new());
    }
    let alias = match (key, value.as_str()) {
        ("interface", "usb3" | "usb3.0" | "usb 3.0") => Some(("usb3", "USB3")),
        ("interface", "gige") => Some(("gige", "GigE")),
        ("color_mode", "mono" | "monochrome" | "黑白") => Some(("mono", "黑白")),
        ("color_mode", "color" | "colour" | "彩色") => Some(("color", "彩色")),
        ("color_mode", "near ir" | "near-infrared" | "nir") => Some(("nir", "近红外")),
        ("shutter_type", "global" | "global shutter" | "全局" | "全局快门") => {
            Some(("global", "全局快门"))
        }
        (
            "shutter_type",
            "rolling" | "rolling shutter" | "卷帘" | "卷帘快门" | "滚动" | "滚动快门",
        ) => Some(("rolling", "卷帘快门")),
        ("shutter_type", "rolling/globalresetrealease" | "rolling/globalresetrelease") => {
            Some(("rolling_global_reset", "卷帘 / 全局复位释放"))
        }
        ("lens_mount", "c" | "c-mount" | "c mount" | "c口" | "c interface" | "c接口") => {
            Some(("c", "C"))
        }
        ("lens_mount", "cs" | "cs-mount" | "cs mount" | "cs口" | "cs interface" | "cs接口") => {
            Some(("cs", "CS"))
        }
        ("lens_type", "fixed" | "fixedfocal" | "定焦") => Some(("fixed_focal", "定焦")),
        ("lens_type", "objecttelecentric" | "物方远心" | "物方远心镜头") => {
            Some(("object_telecentric", "物方远心"))
        }
        ("lens_type", "bitelecentric" | "双远心" | "双远心镜头") => {
            Some(("bi_telecentric", "双远心"))
        }
        ("lens_type", "telecentric" | "远心" | "远心镜头") => {
            Some(("telecentric", "远心（未细分）"))
        }
        ("lens_type", "fixedmagnification" | "定倍率") => {
            Some(("fixed_magnification", "定倍率"))
        }
        ("lens_type", "linescan" | "线扫" | "线扫镜头") => Some(("line_scan", "线扫镜头")),
        ("lens_type", "zoom") => Some(("zoom", "变倍镜头")),
        ("lens_type", "microscopeobjective") => Some(("microscope_objective", "显微物镜")),
        ("lens_type", "tubelens") => Some(("tube_lens", "管镜")),
        ("lens_type", "opticalassembly") => Some(("optical_assembly", "组合光学组件")),
        ("lens_type", "unclassified") => Some(("unclassified", "类型待核")),
        ("light_type", "bar") => Some(("bar", "条形光源")),
        ("light_type", "ring") => Some(("ring", "环形光源")),
        ("light_type", "coaxial") => Some(("coaxial", "同轴光源")),
        ("light_type", "backlight") => Some(("backlight", "背光")),
        ("light_type", "dome") => Some(("dome", "穹顶光源")),
        ("light_type", "telecentricbacklight") => Some(("telecentricbacklight", "远心背光")),
        ("color", "red" | "红色") => Some(("red", "红色")),
        ("color", "green" | "绿色") => Some(("green", "绿色")),
        ("color", "blue" | "蓝色") => Some(("blue", "蓝色")),
        ("color", "white" | "白色") => Some(("white", "白色")),
        ("color", "ir" | "红外") => Some(("ir", "红外")),
        ("color", "uv" | "紫外") => Some(("uv", "紫外")),
        ("mode", "continuous") => Some(("continuous", "连续")),
        ("mode", "strobe") => Some(("strobe", "频闪")),
        _ => None,
    };
    alias
        .map(|(value, label)| (value.into(), label.into()))
        .unwrap_or_else(|| (value, raw.trim().into()))
}
