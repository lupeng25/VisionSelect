use serde_json::{Value, json};
use vision_core::{
    model::Project,
    scan,
    store::{Store, StoreService},
};

fn payload(changes: Value) -> Value {
    let mut input: Value = serde_json::from_str(include_str!("fixtures/scan-plan.json")).unwrap();
    input
        .as_object_mut()
        .unwrap()
        .extend(changes.as_object().unwrap().clone());
    json!({"input":input})
}
fn calc(changes: Value) -> Value {
    scan::calculate(&payload(changes)).unwrap()
}
fn expect(result: &Value, values: &[(&str, f64)]) {
    for &(key, expected) in values {
        let actual = result[key].as_f64().unwrap();
        assert!(
            (actual - expected).abs() < 1e-8,
            "{key}: {actual} != {expected}"
        );
    }
}
#[test]
fn geometry_sampling_and_speed() {
    let r = calc(json!({"tolerance":2,"repeat_factor":10}));
    expect(
        &r,
        &[
            ("width", 110.),
            ("range", 44.),
            ("near", 113.),
            ("far", 157.),
            ("interval", 0.1),
            ("x_um", 50.),
            ("required_points", 2200.),
            ("z_repeat", 5.),
            ("min_hz", 5000.),
            ("recommended", 6250.),
            ("required", 3000.),
            ("suggested_lines", 3750.),
            ("scan_ms", 600.),
        ],
    );
    assert_eq!(r["issues"], json!([]));
    let r = calc(json!({"features":false,"distance":null,"x_um":45,"interval":0.2,"z_repeat":4}));
    assert!(r["near"].is_null());
    expect(
        &r,
        &[("required_points", 2445.), ("z_repeat", 4.), ("hz", 2500.)],
    );
    assert!(r["patch"].get("travel").is_none());
}
#[test]
fn inverse_solutions_and_actual_frequency() {
    expect(
        &calc(json!({"solve":"time","time_ms":1200})),
        &[("speed", 250.), ("hz", 2500.)],
    );
    expect(
        &calc(json!({"solve":"speed","hz":7000})),
        &[("speed", 700.)],
    );
    expect(
        &calc(json!({"solve":"pitch","hz":4000})),
        &[("interval", 0.125), ("lines", 2400.)],
    );
    let slow = calc(json!({"operating_hz":4000,"trigger":"external"}));
    expect(&slow, &[("pitch", 0.125), ("min_hz", 5000.)]);
    assert!(slow["issues"].to_string().contains("采样不足"));
    assert_eq!(scan::count(1., 0.), None);
    assert_eq!(scan::count(1., 0.09999999999999999), Some(10.));
}
#[test]
fn encoder_integer_division_and_mechanics() {
    let r = calc(json!({"trigger":"encoder","features":false,"interval":0.059}));
    expect(
        &r,
        &[
            ("step", 0.01),
            ("suggested_divider", 5.),
            ("pitch", 0.05),
            ("pulse_hz", 50000.),
            ("hz", 10000.),
        ],
    );
    assert_eq!(r["patch"]["per_profile"], 5);
    let r = calc(
        json!({"trigger":"encoder","mechanical":true,"ratio":2,"diameter":200./std::f64::consts::PI}),
    );
    expect(&r, &[("step", 0.01), ("divider", 10.), ("hz", 5000.)]);
    let r = calc(json!({"trigger":"encoder","pulses":100,"pulse_hz":800}));
    assert_eq!(r["divider"], 1);
    assert!(r["issues"].to_string().contains("单个脉冲"));
    assert!(r["issues"].to_string().contains("标定"));
}
#[test]
fn exposure_and_storage_budgets() {
    let r = calc(json!({}));
    expect(
        &r,
        &[
            ("period", 200.),
            ("budget", 190.),
            ("max_exposure", 40.),
            ("displacement", 0.02),
            ("line_bytes", 9600.),
            ("mbps", 48.),
            ("load", 38.4),
            ("part_mb", 28.8),
            ("cycle", 800.),
            ("per_min", 75.),
            ("hourly", 129.6),
            ("daily", 1036.8),
        ],
    );
    for (format, b) in [
        ("height", 2),
        ("intensity", 1),
        ("both", 3),
        ("xyz", 12),
        ("xyzi", 13),
        ("custom", 4),
    ] {
        let r = calc(json!({"output":format,"bytes":4,"save_percent":50}));
        expect(
            &r,
            &[
                ("line_bytes", 3200. * b as f64),
                ("daily", 172.8 * b as f64),
            ],
        );
    }
    let r = calc(json!({"exposure":191,"link_mbps":300}));
    assert_eq!(r["issues"].as_array().unwrap().len(), 3);
}
#[test]
fn invalid_inputs_do_not_generate_patches() {
    for v in [
        json!({"width":0}),
        json!({"height":-1}),
        json!({"dy":null}),
        json!({"safety":1.1}),
        json!({"distance":35}),
        json!({"points":1.5}),
        json!({"trigger":"encoder","pulses":0}),
        json!({"trigger":"encoder","solve":"pitch"}),
        json!({"trigger":"encoder","mechanical":true,"multiplier":3}),
        json!({"save_percent":101}),
        json!({"hours":25}),
        json!({"output":"custom","bytes":0}),
        json!({"linearity":-1}),
        json!({"trigger":"unknown"}),
    ] {
        assert!(scan::plan(&payload(v.clone())).is_err(), "{v}");
    }
}
#[test]
fn project_round_trip_without_mutating_legacy_parameters() {
    let mut legacy = json!(Project::default());
    let params = &mut legacy["parameters"];
    assert!(params.get("scan_limits").is_none());
    let old = params.clone();
    let patch = calc(json!({"z_resolution":1,"linearity":0.04}))["patch"].clone();
    params
        .as_object_mut()
        .unwrap()
        .extend(patch.as_object().unwrap().clone());
    for (k, v) in old.as_object().unwrap() {
        if patch.get(k).is_none() {
            assert_eq!(v, &params[k])
        }
    }
    let current: Project = serde_json::from_value(legacy).unwrap();
    current.validate().unwrap();
    assert_eq!(json!(current.parameters.scan_limits), patch["scan_limits"]);
}
#[test]
fn real_catalog_and_workbench_agree() {
    let dir = tempfile::tempdir().unwrap();
    let svc = StoreService::new(Store::open(dir.path()).unwrap()).unwrap();
    let mut body = payload(json!({}));
    let result = svc.dispatch("match_3d", body.clone()).unwrap();
    let rows = result.as_array().unwrap();
    assert_eq!(rows.len(), 195);
    let mut stats = std::collections::BTreeMap::new();
    let mut grades = [0; 3];
    let mut example = Value::Null;
    for row in rows {
        let camera = svc
            .dispatch("scan_camera", json!({"id":row["id"]}))
            .unwrap();
        for k in ["manufacturer", "id"] {
            assert_eq!(camera[k], row[k])
        }
        *stats
            .entry(camera["manufacturer"].as_str().unwrap().to_owned())
            .or_insert(0) += 1;
        for k in [
            "profilePoints",
            "scanRateMaxHz",
            "profileDataIntervalUm",
            "workingDistanceMinMm",
            "workingDistanceMaxMm",
            "xFovMinMm",
            "xFovReferenceMm",
            "zRepeatabilityUm",
            "zResolutionUm",
            "zLinearityPercentOfRange",
            "exposureTimeMinUs",
            "exposureTimeMaxUs",
            "encoderRateMaxHz",
            "supportsEncoder",
            "supportsExternalTrigger",
        ] {
            *stats.entry(k.to_owned()).or_insert(0) += i32::from(!camera["specs"][k].is_null());
        }
        body["camera"] = camera;
        let v = svc.dispatch("calculate_3d", body.clone()).unwrap();
        let e = &v["evaluation"];
        assert_eq!(
            row["failed"].as_array().unwrap().len() as u64,
            e["failed"].as_u64().unwrap()
        );
        let group = row["group"].as_u64().unwrap() as usize;
        grades[group] += 1;
        assert!(group > 0);
        if row["model"] == "Gocator 2320" {
            example = body["camera"].clone()
        }
    }
    println!("覆盖情况 {stats:?} 默认分组 {grades:?}");
    assert!(example.is_object());
    for tech in ["线共焦", "点激光", "结构光快照", "双目", ""] {
        body["camera"]["specs"]["technology"] = json!(tech);
        assert!(scan::calculate(&body).is_err());
    }
    example["model"] = json!("测试仪器");
    example["specs"] = json!({"technology":"线激光轮廓","zMeasurementRangeMm":100,"zRepeatabilityUm":2,"profileDataIntervalUm":30,"workingDistanceMinMm":100,"workingDistanceMaxMm":200,"referenceDistanceMm":150,"xFovReferenceMm":150,"scanRateMaxHz":8000,"exposureTimeMinUs":5,"exposureTimeMaxUs":100,"zResolutionUm":1,"zLinearityPercentOfRange":0.01});
    body = payload(json!({"operating_hz":6250,"z_resolution":2,"linearity":0.02}));
    body["camera"] = example;
    let status = |p: &Value, k: &str| {
        scan::calculate(p).unwrap()["evaluation"]["checks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["key"] == k)
            .unwrap()["status"]
            .clone()
    };
    assert_eq!(status(&body, "scan_full_width"), "unknown");
    body["camera"]["specs"]["xFovMinMm"] = json!(110);
    assert_eq!(status(&body, "scan_full_width"), "passed");
    assert_eq!(scan::calculate(&body).unwrap()["evaluation"]["failed"], 0);
    body["camera"]["specs"]["xFovReferenceMm"] = json!(90);
    assert_eq!(status(&body, "scan_full_width"), "failed");
    body["input"]["distance"] = json!(120);
    assert_eq!(status(&body, "scan_envelope"), "failed");
}
#[test]
#[ignore = "仅用于 Release 性能验证"]
fn benchmark_plan() {
    let p = payload(json!({}));
    let start = std::time::Instant::now();
    for _ in 0..10000 {
        std::hint::black_box(scan::plan(std::hint::black_box(&p)).unwrap());
    }
    println!(
        "单次计算均值 {:.3} μs",
        start.elapsed().as_secs_f64() * 100.
    );
}

#[test]
fn imported_specs_refresh_the_index_and_save_independently() {
    let dir = tempfile::tempdir().unwrap();
    let svc = StoreService::new(Store::open(dir.path()).unwrap()).unwrap();
    let body = payload(json!({"operating_hz":6250,"z_resolution":2,"linearity":0.02}));
    let matches = || svc.dispatch("match_3d", body.clone()).unwrap();
    assert_eq!(matches().as_array().unwrap().len(), 195);
    let mut data = json!({"kind":"three_d","values":{"manufacturer":"测试","model":"TEST-SCAN","technology":"线激光轮廓","zMeasurementRangeMm":"100","zRepeatabilityUm":"2","profileDataIntervalUm":"30","workingDistanceMinMm":"100","workingDistanceMaxMm":"200","referenceDistanceMm":"150","xFovReferenceMm":"150","xFovMinMm":"110","scanRateMaxHz":"8000","scanRateMinHz":"9000","exposureTimeMinUs":"5","exposureTimeMaxUs":"100","zResolutionUm":"1","zLinearityPercentOfRange":"0.01"}});
    assert!(
        svc.dispatch("hardware_preview", data.clone()).unwrap()["errors"][0]["message"]
            .as_str()
            .unwrap()
            .contains("最低轮廓频率")
    );
    data["values"]["scanRateMinHz"] = json!("500");
    data["values"]["xFovMinMm"] = json!("160");
    assert!(
        svc.dispatch("hardware_preview", data.clone()).unwrap()["errors"][0]["message"]
            .as_str()
            .unwrap()
            .contains("最小视场")
    );
    data["values"]["xFovMinMm"] = json!("110");
    let preview = svc.dispatch("hardware_preview", data).unwrap();
    let saved = svc.dispatch("import_commit", preview).unwrap();
    let rows = matches();
    assert_eq!(rows.as_array().unwrap().len(), 196);
    assert_eq!(rows[0]["model"], "TEST-SCAN");
    assert_eq!(rows[0]["group"], 0, "{}", rows[0]);
    let mut project = Project {
        parameters: scan::plan(&body).unwrap().parameters,
        mode: vision_core::model::Mode::Scanning,
        ..Default::default()
    };
    project.hardware[3] = Some(serde_json::from_value(saved["item"].clone()).unwrap());
    let mut writer = Store::open(dir.path()).unwrap();
    writer.save(&project).unwrap();
    drop(writer);
    svc.dispatch("hardware_undo", saved).unwrap();
    assert_eq!(matches().as_array().unwrap().len(), 195);
    let loaded = svc
        .dispatch("load_project", json!({"id":project.id}))
        .unwrap();
    assert_eq!(
        loaded["parameters"]["scan_limits"],
        json!(project.parameters.scan_limits)
    );
    assert_eq!(loaded["hardware"][3]["model"], "TEST-SCAN");
}
