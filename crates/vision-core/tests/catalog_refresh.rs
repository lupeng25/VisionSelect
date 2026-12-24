use rusqlite::params;
use serde_json::json;
use vision_core::{catalog, model::Kind, store::Store};

#[test]
fn december_catalog_has_unique_ids_sources_and_selectable_specs() {
    use std::collections::HashSet;
    use vision_core::{engine, model::Project};

    let items = catalog::built_in().unwrap();
    let mut ids = HashSet::new();
    let mut previous = HashSet::new();
    let mut added = HashSet::new();
    let mut count = 0;
    for item in &items {
        assert!(ids.insert(&item.id), "重复设备 {}", item.id);
        let (date, source) = if item.kind == Kind::ThreeD {
            ("sourceDate", "sourceUrl")
        } else {
            ("source_date", "source_url")
        };
        if item.text(date) == "2026-12-23" {
            count += 1;
            assert!(item.text(source).starts_with("https://"), "{}", item.id);
            added.insert(item.manufacturer.as_str());
        } else {
            previous.insert(item.manufacturer.as_str());
        }
    }
    assert_eq!(count, 1536);
    assert_eq!(
        added.difference(&previous).copied().collect::<Vec<_>>(),
        ["Basler"]
    );
    assert_eq!(
        items.iter().filter(|h| h.manufacturer == "Basler").count(),
        427
    );
    let find = |model: &str| items.iter().find(|h| h.model == model).unwrap();
    let camera = find("a2A1920-160umBAS");
    assert_eq!(camera.number("max_fps"), Some(164.));
    assert_eq!(camera.number("bandwidth_mbps"), None);
    assert_eq!(camera.text("lens_mount"), "C");
    let mut project = Project::default();
    project.hardware[0] = Some(camera.clone());
    project.hardware[1] = Some(find("OPT-CH05-65C-F11").clone());
    project.parameters.distance = 65.;
    let result = engine::evaluate(&project).unwrap();
    assert!((result.fov_x.unwrap() - 13.248).abs() < 1e-6);
    assert!((result.fov_y.unwrap() - 8.28).abs() < 1e-6);
    project.hardware[1] = Some(find("XF-PTL05582-M95-12-VI").clone());
    assert_eq!(engine::evaluate(&project).unwrap().fov_x, None);
    assert_eq!(find("XF-PTI020-(C)").number("wavelength_nm"), None);
    assert_eq!(find("MV-DB500S-S").number("xFovFarMm"), None);
    assert_eq!(find("SRI6180").number("referenceDistanceMm"), Some(175.));
}

#[test]
fn december_upgrade_preserves_custom_camera_and_fills_missing_models_once() {
    let directory = tempfile::tempdir().unwrap();
    Store::open_legacy(directory.path()).unwrap();
    let db = rusqlite::Connection::open(directory.path().join("visionselect.sqlite")).unwrap();
    db.execute(
        "DELETE FROM metadata WHERE key='builtin_catalog_20261223'",
        [],
    )
    .unwrap();
    let removed = db
        .execute(
            "DELETE FROM hardware
         WHERE json_extract(document, '$.specs.source_date') = '2026-12-23'
            OR json_extract(document, '$.specs.sourceDate') = '2026-12-23'",
            [],
        )
        .unwrap();
    assert_eq!(removed, 1536);
    let custom = catalog::from_specs(
        Kind::Camera,
        json!({"manufacturer":"Basler","model":"a2A1920-160umBAS","pixel_size_um":4.2})
            .as_object()
            .unwrap()
            .clone(),
        "用户导入",
    )
    .unwrap();
    db.execute(
        "INSERT INTO hardware(id,kind,manufacturer,model,document) VALUES(?1,?2,?3,?4,?5)",
        params![
            custom.id,
            custom.kind.key(),
            custom.manufacturer,
            custom.model,
            serde_json::to_string(&custom).unwrap()
        ],
    )
    .unwrap();
    drop(db);
    for _ in 0..2 {
        let mut store = Store::open_legacy(directory.path()).unwrap();
        let counts = store
            .dispatch("bootstrap", json!({"compact":true}))
            .unwrap();
        assert_eq!(
            counts["counts"],
            json!({"camera":2123,"lens":2736,"light":2193,"three_d":294})
        );
        let page = store
            .dispatch("catalog", json!({"kind":"camera","search":custom.model}))
            .unwrap();
        assert_eq!(page["total"], 1);
        assert_eq!(page["items"][0]["origin"], "用户导入");
        assert_eq!(page["items"][0]["specs"]["pixel_size_um"], 4.2);
    }
}

#[test]
fn verified_batch_keeps_only_confirmed_specifications() {
    let cameras = catalog::verified_cameras().unwrap();
    assert_eq!(cameras.len(), 3);
    let daheng = cameras
        .iter()
        .find(|item| item.model == "MER3-533-170X2M-SWIR F02")
        .unwrap();
    assert_eq!(daheng.number("signal_noise_ratio_db"), Some(46.328));
    assert_eq!(daheng.number("dynamic_range_db"), None);
    assert_eq!(daheng.number("bandwidth_mbps"), None);

    let opt = cameras
        .iter()
        .find(|item| item.model == "OPT-CC1-C250-GG3-00")
        .unwrap();
    assert_eq!(opt.number("resolution_x"), Some(5120.));
    assert_eq!(opt.number("max_fps"), None);
    assert!(
        opt.text("catalog_list_url")
            .starts_with("https://en.optmv.com/")
    );

    let three_d = catalog::verified_three_d().unwrap();
    assert_eq!(three_d.len(), 1);
    let sri = &three_d[0];
    assert_eq!(sri.model, "SRI9022");
    assert_eq!(sri.number("zMeasurementRangeMm"), Some(5.2));
    assert_eq!(sri.number("profilePoints"), None);
    assert_eq!(sri.number("profileDataIntervalUm"), None);
    assert!(!sri.text("specConflictNote").is_empty());

    let hikrobot = catalog::hikrobot_cameras().unwrap();
    assert_eq!(hikrobot.len(), 40);
    assert!(hikrobot.iter().all(|item| {
        item.number("resolution_x").is_some()
            && item.number("resolution_y").is_some()
            && item.number("pixel_size_um").is_some()
            && item.number("max_fps").is_some()
            && !item.text("source_url").is_empty()
            && item.number("bandwidth_mbps").is_none()
    }));

    let daheng_batch = catalog::daheng_cameras().unwrap();
    assert_eq!(daheng_batch.len(), 117);
    assert!(daheng_batch.iter().all(|item| {
        item.number("resolution_x").is_some()
            && item.number("resolution_y").is_some()
            && item.number("pixel_size_um").is_some()
            && item.number("max_fps").is_some()
            && !item.text("interface").is_empty()
            && item
                .text("source_url")
                .starts_with("https://en.daheng-imaging.com/show-")
            && item.number("bandwidth_mbps").is_none()
            && item.number("dynamic_range_db").is_none()
    }));
    let uv = daheng_batch
        .iter()
        .find(|item| item.model == "MARS-420-238U3DM-UV")
        .unwrap();
    assert_eq!(uv.text("color_mode"), "");
    assert_eq!(uv.text("catalog_spectrum"), "UV");
    let multi_mount = daheng_batch
        .iter()
        .find(|item| item.model == "MARS-1410-342X2M")
        .unwrap();
    assert_eq!(multi_mount.text("lens_mount"), "");
    assert!(!multi_mount.text("catalog_mount").is_empty());
}

#[test]
fn old_records_show_missing_provenance_without_claiming_a_model_source() {
    let builtin = catalog::built_in().unwrap();
    let camera_backlog = builtin
        .iter()
        .filter(|item| item.kind == Kind::Camera && !item.text("source_status").is_empty())
        .count();
    let lens_backlog = builtin
        .iter()
        .filter(|item| item.kind == Kind::Lens && !item.text("source_status").is_empty())
        .count();
    assert_eq!(camera_backlog, 1393);
    assert_eq!(
        builtin
            .iter()
            .filter(|item| item.kind == Kind::Camera && item.text("source_url").is_empty())
            .count(),
        635
    );
    let hikrobot_sources = builtin
        .iter()
        .filter(|item| {
            item.kind == Kind::Camera
                && item.manufacturer == "Hikrobot"
                && item
                    .text("source_url")
                    .starts_with("https://www.hikrobotics.com/en/machinevision/productdetail/")
        })
        .count();
    assert_eq!(hikrobot_sources, 561);
    let hikrobot_color_conflict = builtin
        .iter()
        .find(|item| item.model == "MV-CH650-90YC-F-NN")
        .unwrap();
    assert!(
        hikrobot_color_conflict
            .text("source_url")
            .contains("hikrobotics.com")
    );
    assert!(
        hikrobot_color_conflict
            .text("source_status")
            .contains("Type 与 Mono")
    );
    let hikrobot_lens_conflict = builtin
        .iter()
        .find(|item| item.model == "LF5545M-M72")
        .unwrap();
    assert!(
        hikrobot_lens_conflict
            .text("source_url")
            .contains("hikrobotics.com")
    );
    assert!(
        hikrobot_lens_conflict
            .text("source_status")
            .contains("配置表 Model")
    );
    assert_eq!(
        builtin
            .iter()
            .filter(|item| {
                item.kind == Kind::Camera
                    && item.manufacturer == "Daheng Imaging"
                    && item
                        .text("source_url")
                        .starts_with("https://en.daheng-imaging.com/")
            })
            .count(),
        357
    );
    assert_eq!(lens_backlog, 973);
    assert_eq!(
        builtin
            .iter()
            .filter(|item| item.kind == Kind::Lens && item.text("source_url").is_empty())
            .count(),
        884
    );
    let coolens: Vec<_> = builtin
        .iter()
        .filter(|item| {
            item.kind == Kind::Lens
                && item.manufacturer == "COOLENS"
                && item.text("source_date") != "2026-12-23"
        })
        .collect();
    assert_eq!(coolens.len(), 752);
    assert!(coolens.iter().all(|item| {
        item.text("catalog_list_url")
            .starts_with("https://www.coolens.cn/product/")
    }));
    let hikrobot_list = builtin
        .iter()
        .filter(|item| {
            item.kind == Kind::ThreeD
                && item.manufacturer == "海康机器人"
                && !item.text("source_status").is_empty()
        })
        .count();
    assert_eq!(hikrobot_list, 69);
    assert_eq!(
        builtin
            .iter()
            .filter(|item| {
                item.kind == Kind::ThreeD
                    && item.manufacturer == "海康机器人"
                    && item
                        .text("sourceUrl")
                        .starts_with("https://www.hikrobotics.com/en/machinevision/productdetail/")
            })
            .count(),
        44
    );
    let daheng_lenses: Vec<_> = builtin
        .iter()
        .filter(|item| item.kind == Kind::Lens && item.manufacturer == "Daheng Imaging")
        .collect();
    assert_eq!(daheng_lenses.len(), 41);
    assert!(daheng_lenses.iter().all(|item| {
        item.text("source_url")
            .starts_with("https://en.daheng-imaging.com/")
    }));
}

#[test]
fn mvotem_light_sources_are_available_in_fresh_and_existing_libraries() {
    let builtin = catalog::built_in().unwrap();
    let without_single_wavelength: Vec<_> = builtin
        .iter()
        .filter(|item| item.kind == Kind::Light && !item.text("wavelength_status").is_empty())
        .collect();
    assert_eq!(without_single_wavelength.len(), 784);
    assert!(
        without_single_wavelength
            .iter()
            .all(|item| item.number("wavelength_nm").is_none())
    );
    let lights: Vec<_> = builtin
        .iter()
        .filter(|item| item.kind == Kind::Light && item.manufacturer == "慕藤光")
        .collect();
    assert_eq!(lights.len(), 188);
    assert!(lights.iter().all(|item| {
        item.text("source_url")
            .starts_with("https://www.mvotem.com/list_100/")
            && item.text("source_url").ends_with(".html")
            && item.text("source_date") == "2026-09-28"
    }));

    let directory = tempfile::tempdir().unwrap();
    Store::open_legacy(directory.path()).unwrap();
    let database =
        rusqlite::Connection::open(directory.path().join("visionselect.sqlite")).unwrap();
    let id = lights[0].id.clone();
    let raw: String = database
        .query_row("SELECT document FROM hardware WHERE id=?1", [&id], |row| {
            row.get(0)
        })
        .unwrap();
    let mut old_record: serde_json::Value = serde_json::from_str(&raw).unwrap();
    let specs = old_record["specs"].as_object_mut().unwrap();
    specs.remove("source_url");
    specs.remove("source_date");
    specs.remove("source_content_id");
    database
        .execute(
            "UPDATE hardware SET document=?1 WHERE id=?2",
            params![old_record.to_string(), id],
        )
        .unwrap();
    drop(database);
    let mut store = Store::open_legacy(directory.path()).unwrap();
    let result = store
        .dispatch("catalog", json!({"kind":"light","search":lights[0].model}))
        .unwrap();
    assert_eq!(result["total"], 1);
    assert!(
        result["items"][0]["specs"]["source_url"]
            .as_str()
            .unwrap()
            .contains("/list_100/")
    );
}

#[test]
fn older_verified_coe_record_receives_product_status_without_rewriting_database() {
    let directory = tempfile::tempdir().unwrap();
    Store::open_legacy(directory.path()).unwrap();
    let database =
        rusqlite::Connection::open(directory.path().join("visionselect.sqlite")).unwrap();
    let id = "camera:coe:coe-013-m-usb-040-ir-c";
    let raw: String = database
        .query_row("SELECT document FROM hardware WHERE id=?1", [id], |row| {
            row.get(0)
        })
        .unwrap();
    let mut old_record: serde_json::Value = serde_json::from_str(&raw).unwrap();
    old_record["specs"]
        .as_object_mut()
        .unwrap()
        .remove("status");
    database
        .execute(
            "UPDATE hardware SET document=?1 WHERE id=?2",
            params![old_record.to_string(), id],
        )
        .unwrap();
    drop(database);

    let mut store = Store::open_legacy(directory.path()).unwrap();
    let result = store
        .dispatch(
            "catalog",
            json!({"kind":"camera","search":"COE-013-M-USB-040-IR-C"}),
        )
        .unwrap();
    assert_eq!(result["items"][0]["specs"]["status"], "在售状态待核");
    let database =
        rusqlite::Connection::open(directory.path().join("visionselect.sqlite")).unwrap();
    let persisted: String = database
        .query_row("SELECT document FROM hardware WHERE id=?1", [id], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(persisted, old_record.to_string());
}

#[test]
fn verified_batch_migrates_old_library_without_overwriting_user_model() {
    let directory = tempfile::tempdir().unwrap();
    Store::open_legacy(directory.path()).unwrap();
    let db = rusqlite::Connection::open(directory.path().join("visionselect.sqlite")).unwrap();
    for item in catalog::verified_cameras()
        .unwrap()
        .into_iter()
        .chain(catalog::verified_three_d().unwrap())
        .chain(catalog::hikrobot_cameras().unwrap())
        .chain(catalog::daheng_cameras().unwrap())
    {
        db.execute("DELETE FROM hardware WHERE id=?1", [&item.id])
            .unwrap();
    }
    db.execute(
        "DELETE FROM metadata WHERE key IN ('builtin_verified_cameras_20260928','builtin_verified_three_d_20260928','builtin_hikrobot_cameras_20260928','builtin_daheng_cameras_20260928')",
        [],
    )
    .unwrap();
    let custom = catalog::from_specs(
        Kind::Camera,
        json!({"manufacturer":"COE","model":"COE-013-M-USB-040-IR-C","notes":"用户核实版本"})
            .as_object()
            .unwrap()
            .clone(),
        "用户导入",
    )
    .unwrap();
    db.execute(
        "INSERT INTO hardware(id,kind,manufacturer,model,document) VALUES(?1,?2,?3,?4,?5)",
        params![
            custom.id,
            custom.kind.key(),
            custom.manufacturer,
            custom.model,
            serde_json::to_string(&custom).unwrap()
        ],
    )
    .unwrap();
    let hikrobot_custom = catalog::from_specs(
        Kind::Camera,
        json!({"manufacturer":"Hikrobot","model":"MV-CH1050-10YM-M58S-NL","notes":"用户标定版本"})
            .as_object()
            .unwrap()
            .clone(),
        "用户导入",
    )
    .unwrap();
    db.execute(
        "INSERT INTO hardware(id,kind,manufacturer,model,document) VALUES(?1,?2,?3,?4,?5)",
        params![
            hikrobot_custom.id,
            hikrobot_custom.kind.key(),
            hikrobot_custom.manufacturer,
            hikrobot_custom.model,
            serde_json::to_string(&hikrobot_custom).unwrap()
        ],
    )
    .unwrap();
    let daheng_custom = catalog::from_specs(
        Kind::Camera,
        json!({"manufacturer":"Daheng Imaging","model":"MARS-033-262GM-P-TN-SWIR F02","notes":"用户自定义版本"})
            .as_object()
            .unwrap()
            .clone(),
        "用户导入",
    )
    .unwrap();
    db.execute(
        "INSERT INTO hardware(id,kind,manufacturer,model,document) VALUES(?1,?2,?3,?4,?5)",
        params![
            daheng_custom.id,
            daheng_custom.kind.key(),
            daheng_custom.manufacturer,
            daheng_custom.model,
            serde_json::to_string(&daheng_custom).unwrap()
        ],
    )
    .unwrap();
    drop(db);

    let mut store = Store::open_legacy(directory.path()).unwrap();
    let counts = store.dispatch("bootstrap", json!({})).unwrap();
    assert_eq!(counts["counts"]["camera"], 2123);
    assert_eq!(counts["counts"]["three_d"], 294);
    let existing = store
        .dispatch(
            "catalog",
            json!({"kind":"camera","search":"COE-013-M-USB-040-IR-C"}),
        )
        .unwrap();
    assert_eq!(existing["total"], 1);
    assert_eq!(existing["items"][0]["origin"], "用户导入");
    assert_eq!(existing["items"][0]["specs"]["notes"], "用户核实版本");
    let existing_hikrobot = store
        .dispatch(
            "catalog",
            json!({"kind":"camera","search":"MV-CH1050-10YM-M58S-NL"}),
        )
        .unwrap();
    assert_eq!(existing_hikrobot["total"], 1);
    assert_eq!(existing_hikrobot["items"][0]["origin"], "用户导入");
    assert_eq!(
        existing_hikrobot["items"][0]["specs"]["notes"],
        "用户标定版本"
    );
    let existing_daheng = store
        .dispatch(
            "catalog",
            json!({"kind":"camera","search":"MARS-033-262GM-P-TN-SWIR F02"}),
        )
        .unwrap();
    assert_eq!(existing_daheng["total"], 1);
    assert_eq!(existing_daheng["items"][0]["origin"], "用户导入");
    assert_eq!(
        existing_daheng["items"][0]["specs"]["notes"],
        "用户自定义版本"
    );
    let added = store
        .dispatch("catalog", json!({"kind":"three_d","search":"SRI9022"}))
        .unwrap();
    assert_eq!(added["total"], 1);
}
