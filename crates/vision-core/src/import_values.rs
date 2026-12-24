use crate::{Result, model::Kind, table_import::Field};
pub fn manufacturer(kind: Kind, value: &str) -> Result<&str> {
    Ok(match value.to_lowercase().as_str() {
        "海康机器人" | "hikrobot" | "海康机器人（hikrobot）" => {
            if kind == Kind::ThreeD {
                "海康机器人"
            } else {
                "Hikrobot"
            }
        }
        "大恒图像" | "daheng imaging" | "daheng" => "Daheng Imaging",
        "巴斯勒" | "basler" => "Basler",
        "奥普特" | "opt" => "OPT",
        "海康" | "大恒" => return Err("厂家简称有歧义，请填写完整厂家名称".into()),
        _ => value,
    })
}
pub fn number(field: &Field, text: &str) -> Result<f64> {
    if let Ok(value) = text.parse::<f64>() {
        return Ok(value);
    }
    let normalized = text.replace(['μ', 'µ'], "u");
    let normalized = normalized.trim();
    let split = normalized
        .find(|c: char| !c.is_ascii_digit() && !"+-.eE".contains(c))
        .unwrap_or(normalized.len());
    let (n, u) = normalized.split_at(split);
    let invalid = || format!("{}：数值或单位无效（当前：{}）", field.label, text);
    let unit = field.label.split_once(" / ").map_or("", |(_, unit)| unit);
    let suffix = u.trim();
    let shift: i32 = if suffix.is_empty()
        || suffix == unit
        || (unit != "MB/s" && unit.eq_ignore_ascii_case(suffix))
    {
        0
    } else {
        match (field.key, unit, suffix.to_ascii_lowercase().as_str()) {
            ("pmag", _, "x" | "×") | (_, "μm", "um") | (_, "μs", "us") => 0,
            (_, "μm", "mm") | (_, "μs", "ms") | (_, "Hz", "khz") | (_, "nm", "um") => 3,
            (_, "mm", "um") | (_, "μm", "nm") => -3,
            (_, "MP", "万像素" | "万") => -2,
            _ => return Err(invalid()),
        }
    };
    // 十进制单位先移动指数再解析，避免浮点二次舍入形成伪差异。
    if shift == 0 {
        return n.parse().map_err(|_| invalid());
    }
    let (mantissa, exponent) = n.split_once(['e', 'E']).unwrap_or((n, "0"));
    let adjusted = exponent
        .parse::<i32>()
        .ok()
        .and_then(|e| e.checked_add(shift))
        .ok_or_else(invalid)?;
    format!("{mantissa}e{adjusted}")
        .parse()
        .map_err(|_| invalid())
}
pub fn expand(key: &str, text: &str) -> Result<[(&'static str, String); 2]> {
    let (a, b, keys) = if key == "resolution" {
        let (a, b) = text
            .split_once(['x', 'X', '*', '×'])
            .ok_or("分辨率应为宽×高，万像素请对应到标称分辨率")?;
        (a, b, ["resolution_x", "resolution_y"])
    } else {
        let (a, b) = text
            .split_once(['~', '～', '–', '至', '-'])
            .ok_or("工作距离范围应为最小值～最大值（mm）")?;
        (a, b, ["workingDistanceMinMm", "workingDistanceMaxMm"])
    };
    if a.trim().is_empty() || b.trim().is_empty() {
        return Err("组合参数缺少数值".into());
    }
    Ok([(keys[0], a.trim().into()), (keys[1], b.trim().into())])
}
