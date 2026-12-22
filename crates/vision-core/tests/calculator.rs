use serde_json::{Value, json};
use vision_core::{
    calculator::{self, CalculationInput, CalculationResult, MotionInput},
    store::Store,
};

fn compute(input: Value) -> CalculationResult {
    calculator::calculate(serde_json::from_value(input).unwrap()).unwrap()
}
fn metric<'a>(result: &'a CalculationResult, key: &str) -> &'a calculator::CalculationMetric {
    result.metrics.iter().find(|m| m.key == key).unwrap()
}
fn close(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() < 1e-8 * expected.abs().max(1.),
        "{actual} != {expected}"
    );
}
fn optical(method: &str) -> Value {
    json!({"kind":"optics","method":method,"resolution_x":2000,"resolution_y":1000,"pixel_size_um":5,"distance_mm":400,"focal_mm":25,"fov_width":100,"fov_height":80,"magnification":0.25})
}

#[test]
fn resolution_checks_both_axes_and_preserves_aspect_ratio() {
    let r = compute(
        json!({"kind":"resolution","object_width":80,"object_height":60,"margin":10,"pixel_limit":25,"resolution_x":4096,"resolution_y":3000,"pixel_size_um":3.45}),
    );
    assert_eq!(r.status, "failed");
    let minimum = metric(&r, "minimum_resolution");
    assert_eq!((minimum.value, minimum.other), (Some(4000.), Some(3200.)));
    close(metric(&r, "sampling").value.unwrap(), 26.6666666666667);
    let geometry = r.geometry.unwrap();
    close(geometry.width / geometry.height, 4096. / 3000.);
    assert_eq!(
        r.apply,
        json!({"width":80.0,"height":60.0,"margin":10.0,"pixel":25.0})
    );
}

#[test]
fn minimum_pixels_round_up_and_equality_passes() {
    let r = compute(
        json!({"kind":"resolution","object_width":20,"object_height":15.001,"margin":0,"pixel_limit":10,"resolution_x":2000,"resolution_y":2000,"pixel_size_um":5}),
    );
    assert_eq!(metric(&r, "minimum_resolution").other, Some(1501.));
    assert_eq!(r.status, "passed");
}

#[test]
fn optical_inverse_covers_the_more_constraining_vertical_axis() {
    let focal = compute(optical("focal"));
    close(metric(&focal, "focal").value.unwrap(), 25.);
    let distance = compute(optical("distance"));
    close(metric(&distance, "distance").value.unwrap(), 400.);
    let fov = compute(optical("fov"));
    assert_eq!(
        (metric(&fov, "fov").value, metric(&fov, "fov").other),
        (Some(160.), Some(80.))
    );
    assert_eq!(fov.apply, json!({"distance":400.0}));
    close(metric(&fov, "image_circle").value.unwrap(), 125_f64.sqrt());
    assert!(!fov.apply.as_object().unwrap().contains_key("measured"));
}

#[test]
fn telecentric_calculations_do_not_apply_a_fictitious_distance() {
    let r = compute(optical("telecentric_fov"));
    assert_eq!(
        (metric(&r, "fov").value, metric(&r, "fov").other),
        (Some(40.), Some(20.))
    );
    assert_eq!(r.apply, json!({}));
    let r = compute(optical("magnification"));
    close(metric(&r, "magnification").value.unwrap(), 0.0625);
    assert_eq!(r.apply, json!({}));
}

#[test]
fn high_magnification_warns_and_impossible_distance_rejects() {
    let mut input = optical("fov");
    input["distance_mm"] = json!(100);
    assert_eq!(compute(input.clone()).status, "unknown");
    input["distance_mm"] = json!(25);
    assert!(calculator::calculate(serde_json::from_value(input).unwrap()).is_err());
    let mut input = optical("distance");
    input["focal_mm"] = json!(1e8);
    assert!(calculator::calculate(serde_json::from_value(input).unwrap()).is_err());
}

#[test]
fn motion_units_and_frame_period_are_independent_limits() {
    let mut input =
        json!({"kind":"motion","sampling_um":10,"speed":100,"exposure":100,"blur":1,"fps":30});
    let r = compute(input.clone());
    assert_eq!(metric(&r, "motion_blur").value, Some(1.));
    assert_eq!(metric(&r, "exposure_limit").value, Some(100.));
    assert_eq!(metric(&r, "travel").value, Some(10.));
    assert_eq!(r.status, "passed");
    input["exposure"] = json!(101);
    assert_eq!(compute(input.clone()).status, "failed");
    input["speed"] = json!(0);
    input["exposure"] = json!(50000);
    let r = compute(input);
    assert_eq!(r.status, "failed");
    assert_eq!(metric(&r, "motion_limit").value, None);
    assert_eq!(metric(&r, "motion_blur").value, Some(0.));
    close(metric(&r, "exposure_limit").value.unwrap(), 1e6 / 30.);
    assert!(r.apply.get("pixel").is_none());
}

#[test]
fn transfer_uses_packed_rows_and_whole_recorded_frames() {
    let mut input = json!({"kind":"data","resolution_x":3,"resolution_y":2,"pixel_format":"Mono12p","fps":3,"duration_seconds":0.7,"bandwidth_mbps":1,"utilization_percent":80});
    let r = compute(input.clone());
    close(metric(&r, "frame_size").value.unwrap(), 10e-6);
    assert_eq!(metric(&r, "frame_count").value, Some(3.));
    close(metric(&r, "storage").value.unwrap(), 30e-9);
    input["pixel_format"] = json!("Mono12");
    close(
        metric(&compute(input.clone()), "frame_size").value.unwrap(),
        12e-6,
    );
    input["bandwidth_mbps"] = json!(0.00001);
    assert_eq!(compute(input).status, "failed");
}

#[test]
fn calculator_rejects_invalid_numbers_and_unknown_formats() {
    for value in [f64::NAN, f64::INFINITY, 0., -1.] {
        assert!(
            calculator::calculate(CalculationInput::Motion(MotionInput {
                sampling_um: value,
                speed: 0.,
                exposure: 1.,
                blur: 1.,
                fps: 1.,
                plan: None
            }))
            .is_err()
        );
    }
    let mut input = optical("fov");
    input["resolution_x"] = json!(1.5);
    assert!(calculator::calculate(serde_json::from_value(input).unwrap()).is_err());
    let mut input = json!({"kind":"data","resolution_x":100,"resolution_y":100,"pixel_format":"Mono12Packed-未知","fps":30,"duration_seconds":60,"bandwidth_mbps":125,"utilization_percent":80});
    assert!(calculator::calculate(serde_json::from_value(input.clone()).unwrap()).is_err());
    input["pixel_format"] = json!("Mono8");
    input["utilization_percent"] = json!(101);
    assert!(calculator::calculate(serde_json::from_value(input).unwrap()).is_err());
}

#[test]
fn shared_dispatch_is_stateless_and_returns_applicable_parameters() {
    let directory = tempfile::tempdir().unwrap();
    let mut store = Store::open(directory.path()).unwrap();
    let before = store.dispatch("bootstrap", json!({})).unwrap();
    let r = store
        .dispatch("calculate_2d", json!({"input":optical("distance")}))
        .unwrap();
    assert_eq!(r["apply"]["distance"], 400.);
    let after = store.dispatch("bootstrap", json!({})).unwrap();
    assert_eq!(before["counts"], after["counts"]);
    assert_eq!(before["projects"], after["projects"]);
    assert!(
        store
            .dispatch("calculate_2d", json!({"input":{"kind":"motion"}}))
            .is_err()
    );
}

#[test]
fn ceil_does_not_add_a_phantom_pixel_or_frame() {
    let r = compute(
        json!({"kind":"resolution","object_width":16.1,"object_height":16.100001,"margin":0,"pixel_limit":10,"resolution_x":2000,"resolution_y":2000,"pixel_size_um":5}),
    );
    let m = metric(&r, "minimum_resolution");
    assert_eq!((m.value, m.other), (Some(1610.), Some(1611.)));
    let r = compute(
        json!({"kind":"data","resolution_x":3,"resolution_y":2,"pixel_format":"Mono12p","fps":1.1,"duration_seconds":100,"bandwidth_mbps":1,"utilization_percent":80}),
    );
    assert_eq!(metric(&r, "frame_count").value, Some(110.));
}

#[test]
fn budgets_respect_both_axes_and_apply_the_converted_limit() {
    for mode in ["defect", "measurement", "position"] {
        let p = json!({"kind":"resolution","object_width":100,"object_height":60,"margin":5,"resolution_x":4400,"resolution_y":2800,"pixel_size_um":3.45,"sampling_goal":{"mode":mode,"size_mm":0.1,"pixels":4}});
        let r = compute(p);
        let req = metric(&r, "minimum_resolution");
        assert_eq!((req.value, req.other), (Some(4400.), Some(2800.)));
        assert_eq!(r.status, "passed");
        assert_eq!(metric(&r, "feature_pixels").value, Some(4.));
        assert_eq!(r.apply["pixel"], 25.);
    }
}
#[test]
fn optics_checks_actual_and_estimated_depth_separately() {
    let mut p = optical("fov");
    p["review"] = json!({"wd_min":300,"wd_max":400,"circle_mm":12,"lp_mm":100,"height_range":12,"f_number":4,"coc_px":1});
    let estimated = compute(p.clone());
    close(metric(&estimated, "depth").value.unwrap(), 10.88);
    assert_eq!(estimated.status, "unknown");
    p["review"]["dof_mm"] = json!(12);
    let measured = compute(p.clone());
    assert_eq!(metric(&measured, "depth_margin").value, Some(0.));
    assert_eq!(measured.status, "neutral");
    for (key, value) in [("wd_max", 399.), ("circle_mm", 11.), ("dof_mm", 10.)] {
        let mut conflict = p.clone();
        conflict["review"][key] = json!(value);
        assert_eq!(compute(conflict).status, "failed");
    }
    let mut tele = optical("telecentric_fov");
    tele["review"] = json!({"angle_max":0.01,"angle":0.02,"nominal_wd":120,"wd_max":100,"distortion":0.05,"distortion_max":0.04});
    let r = compute(tele);
    assert_eq!(r.status, "failed");
    assert!(
        r.summary.contains("远心度")
            && r.summary.contains("畸变")
            && r.summary.contains("工作距离")
    );
    assert!(r.apply.get("distance").is_none());
}
#[test]
fn motion_derives_cadence_and_retains_continuous_light_constraints() {
    for mode in ["per_minute", "per_second", "conveyor"] {
        let mut p = json!({"kind":"motion","speed":0,"fps":0,"sampling_um":20,"exposure":20,"blur":1,"plan":{"rate":{"mode":mode,"pieces":if mode=="per_minute"{600}else{10},"metres_min":60,"pitch_mm":100,"shots":3},"flash_us":5}});
        let r = compute(p.clone());
        assert_eq!(r.apply["fps"], 30.);
        assert_eq!(r.apply["speed"], 1000.);
        assert_eq!(r.status, "passed");
        assert_eq!(metric(&r, "flash_blur").value, Some(0.25));
        assert_eq!(metric(&r, "exposure_limit").value, Some(20.));
        p["plan"]["min_exposure"] = json!(21);
        p["plan"]["max_fps"] = json!(29);
        let r = compute(p);
        assert_eq!(r.status, "failed");
        assert!(r.summary.contains("下限") && r.summary.contains("帧率"));
    }
}
fn recording() -> Value {
    json!({"kind":"data","resolution_x":1000,"resolution_y":1000,"pixel_format":"Mono8","fps":30,"count":4,"bandwidth_mbps":125,"utilization_percent":80,"schedule":{"hours":8,"days":2},"policy":{"mode":"ng","percent":1}})
}
#[test]
fn shared_links_and_stored_files_have_independent_budgets() {
    let mut p = recording();
    let shared = compute(p.clone());
    assert_eq!(shared.status, "failed");
    assert_eq!(metric(&shared, "payload").value, Some(120.));
    close(metric(&shared, "storage").value.unwrap(), 69.12);
    p["independent"] = json!(true);
    p["file_mb"] = json!(0.5);
    let independent = compute(p.clone());
    assert_eq!(independent.status, "passed");
    close(metric(&independent, "storage").value.unwrap(), 34.56);
    assert_eq!(metric(&independent, "link_load").value, Some(30.));
    assert_eq!(metric(&independent, "payload").value, Some(120.));
    p["extra"] =
        json!([{"count":2,"resolution_x":500,"resolution_y":1000,"pixel_format":"RGB8","fps":20}]);
    p["policy"] = json!({"mode":"sample","every":10});
    p["disk_mbps"] = json!(11);
    let r = compute(p);
    assert_eq!(r.status, "failed");
    assert!(r.summary.contains("写盘"));
    assert_eq!(metric(&r, "payload").value, Some(180.));
    close(metric(&r, "disk_write").value.unwrap(), 12.);
    assert_eq!(r.apply["fps"], 30.);
}
#[test]
fn rejects_inverted_or_empty_budgets() {
    for (key, value) in [
        ("policy", json!({"mode":"sample","every":0})),
        ("count", json!(0)),
        ("policy", json!({"mode":"ng","percent":101})),
        ("schedule", json!({"hours":25,"days":2})),
        ("file_mb", json!(0)),
    ] {
        let mut p = recording();
        p[key] = value;
        assert!(calculator::calculate(serde_json::from_value(p).unwrap()).is_err());
    }
    let mut p = optical("fov");
    p["review"] = json!({"wd_min":400,"wd_max":300});
    assert!(calculator::calculate(serde_json::from_value(p).unwrap()).is_err());
}

#[test]
fn inverse_distance_respects_the_lower_installation_bound() {
    let mut p = optical("distance");
    p["review"] = json!({"wd_min":500,"wd_max":520});
    let r = compute(p);
    assert_eq!(r.apply["distance"], 500.);
    assert_ne!(r.status, "failed");
    close(metric(&r, "fov").value.unwrap(), 200.);
    close(metric(&r, "sampling").value.unwrap(), 100.);
}
