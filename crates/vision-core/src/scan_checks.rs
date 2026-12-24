use super::*;

/// 安装距离为相机到工件基准面的距离。仅使用设备明确公布的截面，绝不线性插值。
pub(super) fn scan_constraints(
    e: &mut Evaluation,
    p: &Parameters,
    h: &Hardware,
    l: &crate::scan::Limits,
) {
    let pitch = h.number("profileDataIntervalUm");
    bound(
        e,
        "profile_pitch",
        "X 数据间隔",
        pitch,
        Some(l.x_um),
        true,
        "μm",
        "使用厂家给出的间隔。点数只作估计，需核对实际工作距离和输出模式。",
    );
    if let Some(target) = l.z_resolution {
        bound(
            e,
            "scan_resolution",
            "Z 分辨率",
            h.number("zResolutionUm"),
            Some(target),
            true,
            "μm",
            "按厂家公布的高度分辨率单独核对。",
        );
    }
    if let Some(target) = l.linearity {
        bound(
            e,
            "scan_linearity",
            "Z 线性度",
            h.number("zLinearityPercentOfRange"),
            Some(target),
            true,
            "% MR",
            "按全量程百分比比较，需核对适用条件。",
        );
    }
    if let Some(min) = h.number("scanRateMinHz") {
        bound(
            e,
            "scan_min_rate",
            "最低轮廓频率",
            Some(crate::scan::rate(p)),
            Some(min),
            false,
            "Hz",
            "检查最低扫描频率及所选触发模式。",
        );
    }
    bound(
        e,
        "scan_motion",
        "曝光运动位移",
        Some(p.scan_exposure * p.scan_speed / 1e6),
        Some(l.motion),
        true,
        "mm",
        "匀速曝光期间的位移，仅用于运动风险估算。",
    );
    let Some((a, b)) = l
        .above
        .zip(l.below)
        .filter(|(a, b)| (a + b - p.z_range).abs() < 1e-6)
    else {
        push(
            e,
            "scan_envelope",
            "全高度覆盖",
            Status::Unknown,
            None,
            None,
            "mm",
            "量程已调整，请重新核对基准面上下范围。",
        );
        return;
    };
    let min = h.number("workingDistanceMinMm");
    let max = h.number("workingDistanceMaxMm");
    let guaranteed = h.number("xFovMinMm");
    let Some(distance) = p.scan_distance else {
        push(
            e,
            "scan_envelope",
            "全高度覆盖",
            Status::Unknown,
            None,
            None,
            "mm",
            "尚未填写工件基准面距离，需核对安装位置。",
        );
        return;
    };
    let (near, far) = (distance - a, distance + b);
    let status = if near <= 0.
        || min.is_some_and(|m| near < m - 1e-6)
        || max.is_some_and(|m| far > m + 1e-6)
    {
        Status::Failed
    } else if min.is_some() && max.is_some() {
        Status::Passed
    } else {
        Status::Unknown
    };
    push(
        e,
        "scan_envelope",
        "全高度安装范围",
        status,
        None,
        None,
        "mm",
        &format!("含余量的测量区间 {near:.3}–{far:.3} mm。需完全落在设备工作距离内。"),
    );
    let mut smallest = None::<f64>;
    for (plane, key) in [
        (min, "xFovNearMm"),
        (h.number("referenceDistanceMm"), "xFovReferenceMm"),
        (max, "xFovFarMm"),
    ] {
        if plane.is_some_and(|d| d >= near - 1e-6 && d <= far + 1e-6)
            && let Some(fov) = h.number(key)
        {
            smallest = Some(smallest.map_or(fov, |old| old.min(fov)));
        }
    }
    // 全量程下限足够时可保证局部视场；下限不足不能直接判局部失败。
    let worst = if smallest.is_some_and(|f| f < p.scan_width) {
        smallest
    } else {
        guaranteed.filter(|v| *v >= p.scan_width)
    };
    bound(
        e,
        "scan_full_width",
        "全高度 X 覆盖",
        worst,
        Some(p.scan_width),
        false,
        "mm",
        "仅公开截面不足可判冲突。缺少覆盖整个测量区间的保证值时需复核。",
    );
}
