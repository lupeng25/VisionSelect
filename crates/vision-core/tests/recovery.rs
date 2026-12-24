use serde_json::{Value, json};
use vision_core::{model::Project, store::Store};

fn preview(s: &mut Store, fields: Value, policy: &str) -> Value {
    let mut item = json!({"manufacturer":"测试厂家","model":"合并回归"});
    item.as_object_mut()
        .unwrap()
        .extend(fields.as_object().unwrap().clone());
    s.dispatch("import_preview",json!({"format":"json","kind":"three_d","content":json!({"schemaVersion":1,"cameras":[item]}).to_string(),"policy":policy})).unwrap()
}
fn lookup(s: &mut Store) -> Value {
    s.dispatch("catalog", json!({"kind":"three_d","search":"合并回归"}))
        .unwrap()["items"][0]["specs"]
        .clone()
}
#[test]
fn restore_prune_and_concurrent_preview_do_not_lose_data() {
    let dir = tempfile::tempdir().unwrap();
    let mut a = Store::open(dir.path()).unwrap();
    let mut b = Store::open(dir.path()).unwrap();
    assert!(lookup(&mut a).is_null());
    let stale = preview(&mut a, json!({"scanRateMaxHz":900}), "fill");
    let fresh = preview(&mut b, json!({"scanRateMaxHz":500,"notes":"保留"}), "fill");
    b.dispatch("import_commit", fresh).unwrap();
    assert_eq!(lookup(&mut a)["scanRateMaxHz"], 500);
    assert!(a.dispatch("import_commit", stale).is_err());
    let p = preview(
        &mut a,
        json!({"scanRateMaxHz":600,"exposureTimeMaxUs":25}),
        "fill",
    );
    assert_eq!(p["rows"][0]["changes"].as_array().unwrap().len(), 1);
    a.dispatch("import_commit", p).unwrap();
    assert_eq!(lookup(&mut a)["scanRateMaxHz"], 500);
    let p = preview(&mut a, json!({"scanRateMaxHz":600,"notes":null}), "replace");
    a.dispatch("import_commit", p).unwrap();
    assert_eq!(lookup(&mut a)["scanRateMaxHz"], 600);
    assert_eq!(lookup(&mut a)["notes"], "保留");
    let backups = a.dispatch("list_backups", json!({})).unwrap();
    assert!(backups.as_array().unwrap().len() >= 3);
    assert!(
        a.dispatch("restore_backup", json!({"name":"visionselect.sqlite"}))
            .is_err()
    );
    a.dispatch("restore_backup", backups[0].clone()).unwrap();
    assert_eq!(lookup(&mut a)["scanRateMaxHz"], 500);
    let backups = a.dispatch("list_backups", json!({})).unwrap();
    assert!(
        backups[0]["name"]
            .as_str()
            .unwrap()
            .starts_with("backups/恢复前备份")
    );
    assert!(
        a.dispatch("prune_backups", json!({"keep":1,"names":[]}))
            .is_err()
    );
    let names: Vec<_> = backups
        .as_array()
        .unwrap()
        .iter()
        .skip(1)
        .map(|v| &v["name"])
        .collect();
    assert_eq!(
        a.dispatch("prune_backups", json!({"keep":1,"names":names}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
}
#[test]
fn stale_saves_and_deletions_do_not_overwrite_a_newer_revision() {
    let dir = tempfile::tempdir().unwrap();
    let mut a = Store::open(dir.path()).unwrap();
    let mut b = Store::open(dir.path()).unwrap();
    let mut p = Project::default();
    let v = a.dispatch("save_project", json!({"project":p})).unwrap()["saved_at"].clone();
    p.name = "新版".into();
    b.dispatch("save_project", json!({"project":p,"revision":v}))
        .unwrap();
    p.name = "过期".into();
    assert!(
        a.dispatch("save_project", json!({"project":p,"revision":v}))
            .is_err()
    );
    assert!(a.dispatch("save_project", json!({"project":p})).is_err());
    assert!(
        a.dispatch("delete_project", json!({"id":p.id,"revision":v}))
            .is_err()
    );
    assert_eq!(
        a.dispatch("load_versioned", json!({"id":p.id})).unwrap()["project"]["name"],
        "新版"
    );
    assert_eq!(
        a.dispatch("catalog", json!({"kind":"camera","search":"resolution_x"}))
            .unwrap()["total"],
        0
    );
}

#[test]
fn legacy_partial_record_preserves_existing_fields_and_nulls_never_clear_values() {
    use base64::Engine;
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(dir.path()).unwrap();
    let path = dir.path().join("legacy.sqlite");
    let prepare = |s: &mut Store, policy: &str| {
        s.dispatch("import_preview",json!({"format":"legacy","kind":"camera","policy":policy,"content":base64::engine::general_purpose::STANDARD.encode(std::fs::read(&path).unwrap())})).unwrap()
    };
    let conn = rusqlite::Connection::open(&path).unwrap();
    conn.execute_batch("CREATE TABLE camera_products(model TEXT,manufacturer TEXT,resolution_x INTEGER,pixel_size_um REAL);INSERT INTO camera_products VALUES('旧库合并','厂家',2048,3.45);").unwrap();
    let first = prepare(&mut store, "fill");
    store.dispatch("import_commit", first).unwrap();
    conn.execute_batch("UPDATE camera_products SET resolution_x=4096,pixel_size_um=NULL;")
        .unwrap();
    assert_eq!(prepare(&mut store, "fill")["unchanged"], 1);
    let replace = prepare(&mut store, "replace");
    assert_eq!(replace["rows"][0]["changes"].as_array().unwrap().len(), 1);
    store.dispatch("import_commit", replace).unwrap();
    let found = store
        .dispatch("catalog", json!({"kind":"camera","search":"旧库合并"}))
        .unwrap();
    assert_eq!(found["items"][0]["specs"]["resolution_x"], 4096);
    assert_eq!(found["items"][0]["specs"]["pixel_size_um"], 3.45);
}
#[test]
fn invalid_backup_rolls_back_projects_and_hardware() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(dir.path()).unwrap();
    let project = Project::default();
    store.save(&project).unwrap();
    let input = preview(&mut store, json!({"scanRateMaxHz":550}), "fill");
    let result = store.dispatch("import_commit", input).unwrap();
    let path = std::path::Path::new(result["backup"].as_str().unwrap());
    let backup = rusqlite::Connection::open(path).unwrap();
    backup
        .execute("UPDATE projects SET document='invalid'", [])
        .unwrap();
    drop(backup);
    assert!(
        store
            .dispatch(
                "restore_backup",
                json!({"name":path.file_name().unwrap().to_str().unwrap()})
            )
            .is_err()
    );
    drop(store);
    let mut reopened = Store::open(dir.path()).unwrap();
    assert_eq!(lookup(&mut reopened)["scanRateMaxHz"], 550);
    assert_eq!(
        reopened
            .dispatch("load_project", json!({"id":project.id}))
            .unwrap()["name"],
        project.name
    );
}
