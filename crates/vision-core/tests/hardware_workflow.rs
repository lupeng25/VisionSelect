use base64::Engine;
use serde_json::{Value, json};
use vision_core::{
    hardware_template,
    model::{Kind, Project},
    store::{Store, StoreService},
    table_import,
};

fn save(store: &mut Store, csv: &str) -> Value {
    let data = json!({"kind":"camera","format":"csv","content":csv,"policy":"replace"});
    let mut payload = data.clone();
    payload["mapping"] = table_import::inspect(&data).unwrap()["mapping"].clone();
    let preview = store.dispatch("table_import_preview", payload).unwrap();
    assert_eq!(preview["invalid"], 0, "{preview}");
    store
        .dispatch("import_commit", json!({"token":preview["token"]}))
        .unwrap()
}
fn lookup(store: &mut Store, model: &str) -> Value {
    store
        .dispatch("catalog", json!({"kind":"camera","search":model}))
        .unwrap()["items"][0]
        .clone()
}
#[test]
fn workbook_has_four_mappable_blank_sheets_and_separate_examples() {
    let content =
        base64::engine::general_purpose::STANDARD.encode(hardware_template::workbook().unwrap());
    for kind in Kind::ALL {
        let data = table_import::inspect(
            &json!({"kind":kind,"content":content,"sheet":kind.title(),"format":"excel"}),
        )
        .unwrap();
        assert_eq!(data["total"], 0);
        assert_eq!(data["sheets"].as_array().unwrap().len(), 5);
        assert_eq!(
            data["mapping"],
            json!(
                table_import::fields(kind)
                    .iter()
                    .map(|f| f.key)
                    .collect::<Vec<_>>()
            )
        );
    }
}
#[test]
fn engineering_units_aliases_and_ambiguous_values() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = Store::open(dir.path()).unwrap();
    let camera = json!({"kind":"camera","values":{"manufacturer":"巴斯勒","model":"DEMO","pixel_size_um":"0.00345 mm","resolution_x":"2592 px","resolution_y":"1944","max_fps":"120fps","pixel_format":"Mono8"}});
    let checked = s.dispatch("hardware_check", camera.clone()).unwrap();
    assert_eq!(checked["item"]["manufacturer"], "Basler");
    assert_eq!(checked["item"]["specs"]["pixel_size_um"], 3.45);
    assert_eq!(checked["rate"], 604.66176);
    for (key, bad) in [
        ("manufacturer", "海康"),
        ("pixel_size_um", "2px"),
        ("resolution_y", "500万像素"),
        ("resolution_x", "1.1"),
        ("max_fps", "-1"),
    ] {
        let mut invalid = camera.clone();
        invalid["values"][key] = json!(bad);
        assert!(s.dispatch("hardware_check", invalid).is_err());
    }
    let parsed=s.dispatch("hardware_paste",json!({"kind":"camera","text":"Brand: Basler\nModel: X\nResolution: 500万像素\n未知：XYZ"})).unwrap();
    let parsed = s
        .dispatch(
            "hardware_check",
            json!({"kind":"camera","values":parsed["values"]}),
        )
        .unwrap();
    assert_eq!(parsed["item"]["specs"]["megapixel_rating"], 5.0);
    assert!(parsed["item"]["specs"]["resolution_x"].is_null());
    let lens=s.dispatch("hardware_check",json!({"kind":"lens","values":{"manufacturer":"奥普特","model":"X","lens_type":"双远心","pmag":"0.5X","nominal_wd_mm":"100 mm"}})).unwrap();
    assert_eq!(lens["item"]["specs"]["pmag"], 0.5);
    let light=s.dispatch("hardware_check",json!({"kind":"light","values":{"manufacturer":"测试厂","model":"L","power_w":"5W","wavelength_nm":"0.5μm"}})).unwrap();
    assert_eq!(light["item"]["specs"]["wavelength_nm"], 500.0);
    let three=s.dispatch("hardware_paste",json!({"kind":"three_d","text":"厂家：测试厂\n型号：扫描仪\n工作距离范围：100~150 mm\n参考距离：180mm"})).unwrap();
    assert!(
        s.dispatch(
            "hardware_check",
            json!({"kind":"three_d","values":three["values"]})
        )
        .is_err()
    );
}
#[test]
fn undo_conflict_is_atomic_and_never_rewrites_projects() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = Store::open(dir.path()).unwrap();
    let a = save(&mut s, "厂家,型号,帧率\n测试,UNDO-A,50\n测试,UNDO-B,60");
    let mut project = Project::default();
    project.hardware[0] = Some(serde_json::from_value(lookup(&mut s, "UNDO-A")).unwrap());
    s.save(&project).unwrap();
    let b = save(&mut s, "厂家,型号,帧率\n测试,UNDO-B,70");
    save(&mut s, "厂家,型号,帧率\n测试,KEEP-C,55");
    drop(s);
    let mut s = Store::open(dir.path()).unwrap();
    assert!(
        s.dispatch("hardware_undo", a.clone())
            .unwrap_err()
            .contains("后续修改")
    );
    assert_eq!(lookup(&mut s, "UNDO-A")["specs"]["max_fps"], 50.0);
    s.dispatch("hardware_undo", b).unwrap();
    assert_eq!(lookup(&mut s, "UNDO-B")["specs"]["max_fps"], 60.0);
    s.dispatch("hardware_undo", a.clone()).unwrap();
    assert!(lookup(&mut s, "UNDO-A").is_null());
    assert!(lookup(&mut s, "UNDO-B").is_null());
    assert_eq!(lookup(&mut s, "KEEP-C")["specs"]["max_fps"], 55.0);
    assert!(s.dispatch("hardware_undo", a).is_err());
    let loaded = s
        .dispatch("load_project", json!({"id":project.id}))
        .unwrap();
    assert_eq!(loaded["hardware"][0], json!(project.hardware[0]));
}
#[test]
fn builtin_override_reset_export_and_reimport() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = Store::open(dir.path()).unwrap();
    let first = s
        .dispatch("catalog", json!({"kind":"camera","limit":1}))
        .unwrap()["items"][0]
        .clone();
    let mut p = json!({"kind":"camera","values":{"manufacturer":first["manufacturer"],"model":first["model"],"notes":"现场测试"},"expected":first,"policy":"replace"});
    assert!(s.dispatch("hardware_preview", p.clone()).is_err());
    p["confirmed"] = json!(true);
    let preview = s.dispatch("hardware_preview", p.clone()).unwrap();
    let updated = s.dispatch("import_commit", preview).unwrap()["item"].clone();
    assert!(s.dispatch("hardware_preview", p).is_err());
    let export = s.dispatch("hardware_export", json!({})).unwrap();
    let removed = s
        .dispatch(
            "hardware_remove",
            json!({"id":first["id"],"confirm":true,"expected":updated}),
        )
        .unwrap();
    assert!(s.dispatch("hardware_export", json!({})).is_err());
    assert_eq!(
        s.dispatch("catalog", json!({"kind":"camera","limit":1}))
            .unwrap()["items"][0],
        first
    );
    s.dispatch("hardware_undo", removed).unwrap();
    let other = tempfile::tempdir().unwrap();
    let mut fresh = Store::open(other.path()).unwrap();
    let p = fresh
        .dispatch(
            "import_preview",
            json!({"kind":"camera","format":"user","content":export,"policy":"replace"}),
        )
        .unwrap();
    let saved = fresh.dispatch("import_commit", p).unwrap();
    assert_eq!(saved["item"]["specs"]["notes"], "现场测试");
}
#[test]
fn cached_table_pages_repair_and_release() {
    let dir = tempfile::tempdir().unwrap();
    let s = StoreService::new(Store::open(dir.path()).unwrap()).unwrap();
    let csv = format!(
        "型号,厂家,帧率\n{}",
        (0..210)
            .map(|i| format!("TEST-{i},测试,-1"))
            .collect::<Vec<_>>()
            .join("\n")
    );
    let sheet = s
        .dispatch(
            "table_session",
            json!({"kind":"camera","format":"csv","content":csv}),
        )
        .unwrap();
    let mut payload =
        json!({"session":sheet["session"],"kind":"camera","mapping":sheet["mapping"]});
    let p = s.dispatch("table_import_preview", payload.clone()).unwrap();
    assert_eq!(p["invalid"], 210);
    let errors = s
        .dispatch(
            "import_page",
            json!({"report":p["report"],"all_errors":true}),
        )
        .unwrap();
    assert_eq!(errors.as_array().unwrap().len(), 210);
    let tail = s
        .dispatch(
            "import_page",
            json!({"report":p["report"],"error_offset":200}),
        )
        .unwrap();
    assert_eq!(tail["errors"][9]["row"], 211);
    payload["patches"] = json!({"211":["TEST-209","测试","200fps"]});
    payload["excluded"] = json!([2, 3]);
    payload["skip_invalid"] = json!(true);
    let result = s.dispatch("table_import_preview", payload.clone()).unwrap();
    assert_eq!(result["added"], 1);
    assert_eq!(result["invalid"], 207);
    s.dispatch("table_release", payload.clone()).unwrap();
    assert!(s.dispatch("import_commit", result).is_err());
    assert!(s.dispatch("table_import_preview", payload).is_err());
}
