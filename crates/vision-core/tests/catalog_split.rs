use base64::Engine;
use rusqlite::Connection;
use serde_json::{Value, json};
use std::path::Path;
use vision_core::{
    catalog, catalog_pack,
    model::{Kind, Project},
    store::{Store, StoreService},
};

fn package(path: &Path, v: i64) {
    let items = Kind::ALL
        .into_iter()
        .map(|k| {
            catalog::from_specs(
                k,
                json!({"manufacturer":"测试厂","model":"型号甲","scanRateMaxHz":v*1000})
                    .as_object()
                    .unwrap()
                    .clone(),
                "内置资料",
            )
            .unwrap()
        })
        .collect();
    catalog_pack::publish(path, v, items).unwrap();
}
fn encoded(path: &Path) -> Value {
    json!({"content":base64::engine::general_purpose::STANDARD.encode(std::fs::read(path).unwrap())})
}
fn rate(s: &StoreService) -> i64 {
    s.dispatch("catalog", json!({"kind":"three_d"})).unwrap()["items"][0]["specs"]["scanRateMaxHz"]
        .as_i64()
        .unwrap()
}
fn custom(rate: i64) -> Value {
    json!({"kind":"three_d","format":"json","policy":"replace","content":json!({"schemaVersion":1,"cameras":[{"manufacturer":"测试厂","model":"型号甲","scanRateMaxHz":rate}]}).to_string()})
}
#[test]
fn migrate_old_database_preserves_raw_user_projects_and_history() {
    let d = tempfile::tempdir().unwrap();
    let dir = d.path().join("工作区 # 1");
    let pack = d.path().join("package.sqlite");
    package(&pack, 1);
    let p = Project::default();
    let mut old = Store::open_legacy(&dir).unwrap();
    old.save(&p).unwrap();
    let preview = old.dispatch("import_preview", custom(765)).unwrap();
    let commit = old.dispatch("import_commit", preview).unwrap();
    drop(old);
    let original = std::fs::read(dir.join("visionselect.sqlite")).unwrap();
    let service = StoreService::new(Store::open_catalog(&dir, &pack).unwrap()).unwrap();
    assert_eq!(
        std::fs::read(dir.join("visionselect.sqlite")).unwrap(),
        original
    );
    assert_eq!(rate(&service), 765);
    assert_eq!(
        service
            .dispatch("load_project", json!({"id":p.id}))
            .unwrap()["name"],
        p.name
    );
    for (file, table, count) in [
        ("custom.sqlite", "hardware", 1),
        ("projects.sqlite", "projects", 1),
        ("catalog.sqlite", "devices", 4),
    ] {
        let db = Connection::open(dir.join(file)).unwrap();
        let actual: i32 = db
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
            .unwrap();
        assert_eq!(actual, count);
    }
    service
        .dispatch("hardware_undo", json!({"batch":commit["batch"]}))
        .unwrap();
    assert_eq!(rate(&service), 1000);
    drop(service);
    let reopened = StoreService::new(Store::open_catalog(&dir, &pack).unwrap()).unwrap();
    assert_eq!(rate(&reopened), 1000);
    let name = Path::new(commit["backup"].as_str().unwrap())
        .file_name()
        .unwrap()
        .to_str()
        .unwrap();
    reopened
        .dispatch("restore_backup", json!({"name":name}))
        .unwrap();
    assert_eq!(rate(&reopened), 1000);
    assert_eq!(
        reopened
            .dispatch("load_project", json!({"id":p.id}))
            .unwrap()["name"],
        p.name
    );
}
#[test]
fn install_rollback_reopen_and_restore_do_not_change_user_priority() {
    let d = tempfile::tempdir().unwrap();
    let dir = d.path();
    let pack = dir.join("base.sqlite");
    package(&pack, 1);
    let s = StoreService::new(Store::open_catalog(dir, &pack).unwrap()).unwrap();
    let b = StoreService::new(Store::open_catalog(dir, &pack).unwrap()).unwrap();
    assert_eq!(rate(&b), 1000);
    let stale = b.dispatch("import_preview", custom(123)).unwrap();
    let p = Project::default();
    s.dispatch("save_project", json!({"project":p})).unwrap();
    assert!(s.dispatch("catalog_preview", encoded(&pack)).is_err());
    let next = dir.join("next.sqlite");
    package(&next, 2);
    let personal_files =
        || ["custom.sqlite", "projects.sqlite"].map(|name| std::fs::read(dir.join(name)).unwrap());
    let before = personal_files();
    let preview = s.dispatch("catalog_preview", encoded(&next)).unwrap();
    assert_eq!(preview["count"], 4);
    assert!(
        s.dispatch("catalog_install", json!({"version":1,"digest":"bad"}))
            .is_err()
    );
    s.dispatch(
        "catalog_install",
        json!({"version":1,"digest":preview["digest"]}),
    )
    .unwrap();
    assert!(before == personal_files());
    assert_eq!(rate(&b), 2000);
    assert!(b.dispatch("import_commit", stale).is_err());
    let preview = s.dispatch("import_preview", custom(888)).unwrap();
    let commit = s.dispatch("import_commit", preview).unwrap();
    assert_eq!(rate(&s), 888);
    let before = personal_files();
    s.dispatch("catalog_rollback", json!({"version":2,"previous":1}))
        .unwrap();
    assert!(before == personal_files());
    assert_eq!(rate(&s), 888);
    s.dispatch("hardware_undo", json!({"batch":commit["batch"]}))
        .unwrap();
    assert_eq!(rate(&s), 1000);
    let name = s
        .dispatch("list_backups", json!({}))
        .unwrap()
        .as_array()
        .unwrap()
        .last()
        .unwrap()["name"]
        .clone();
    s.dispatch("restore_backup", json!({"name":name})).unwrap();
    assert_eq!(rate(&s), 1000);
    assert_eq!(
        s.dispatch("load_project", json!({"id":p.id})).unwrap()["name"],
        p.name
    );
    s.dispatch("catalog_rollback", json!({"version":1,"previous":2}))
        .unwrap();
    assert_eq!(rate(&b), 2000);
    drop(s);
    let reopened = StoreService::new(Store::open_catalog(dir, &pack).unwrap()).unwrap();
    assert_eq!(rate(&reopened), 2000);
}
#[test]
fn bad_package_and_failed_migration_leave_original_usable() {
    let d = tempfile::tempdir().unwrap();
    let dir = d.path();
    let pack = dir.join("base.sqlite");
    package(&pack, 1);
    let old = dir.join("visionselect.sqlite");
    Connection::open(&old)
        .unwrap()
        .execute_batch("PRAGMA user_version=99")
        .unwrap();
    assert!(Store::open_catalog(dir, &pack).is_err());
    assert_eq!(
        Connection::open(&old)
            .unwrap()
            .query_row("PRAGMA user_version", [], |r| r.get::<_, i32>(0))
            .unwrap(),
        99
    );
    std::fs::remove_file(old).unwrap();
    let s = StoreService::new(Store::open_catalog(dir, &pack).unwrap()).unwrap();
    package(&pack, 2);
    Connection::open(&pack)
        .unwrap()
        .execute_batch("UPDATE manifest SET digest='invalid'")
        .unwrap();
    assert!(s.dispatch("catalog_preview", encoded(&pack)).is_err());
    assert!(
        s.dispatch("catalog_preview", json!({"content":"AA=="}))
            .is_err()
    );
    assert_eq!(rate(&s), 1000);
}
