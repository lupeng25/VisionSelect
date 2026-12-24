use rusqlite::Connection;
use serde_json::{Value, json};
use vision_core::{model::Project, store::Store};

#[test]
fn new_install_commits_every_batch_and_does_not_seed_again() {
    let dir = tempfile::tempdir().unwrap();
    drop(Store::open_legacy(dir.path()).unwrap());
    let db = Connection::open(dir.path().join("visionselect.sqlite")).unwrap();
    let flags = || {
        db.query_row(
            "SELECT count(*) FROM metadata WHERE key='seeded' OR key LIKE 'builtin_%'",
            [],
            |row| row.get::<_, i64>(0),
        )
        .unwrap()
    };
    assert!(flags() >= 8);
    let before = db
        .query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
        .unwrap();
    drop(Store::open_legacy(dir.path()).unwrap());
    assert_eq!(
        db.query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        before
    );
}

#[test]
fn compact_summary_paging_and_literal_search_preserve_legacy_api() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open_legacy(dir.path()).unwrap();
    for i in 0..37 {
        store
            .save(&Project {
                name: format!("视觉Ö_% {i}"),
                ..Default::default()
            })
            .unwrap();
    }
    let old = store.dispatch("bootstrap", Value::Null).unwrap();
    assert_eq!(old["projects"].as_array().unwrap().len(), 37);
    let summary = store
        .dispatch("bootstrap", json!({"compact":true}))
        .unwrap();
    assert!(summary.get("projects").is_none());
    assert!(summary.get("default_evaluation").is_none());
    let initial = store
        .dispatch("bootstrap", json!({"compact":true,"evaluate_default":true}))
        .unwrap();
    let direct = store
        .dispatch("evaluate", json!({"project":initial["default_project"]}))
        .unwrap();
    assert_eq!(initial["default_evaluation"], direct);
    assert_eq!(summary["project_count"], 37);
    let last = store
        .dispatch("project_page", json!({"search":"视觉ö_%","page":10}))
        .unwrap();
    assert_eq!(last["page"], 1);
    assert_eq!(last["items"][0], old["projects"][36]);
    assert_eq!(
        store
            .dispatch("project_page", json!({"search":"%_"}))
            .unwrap()["total"],
        0
    );
    let p = &last["items"][0];
    let response = store
        .dispatch(
            "delete_project",
            json!({"id":p["id"],"revision":p["updated_at"],"compact":true}),
        )
        .unwrap();
    assert_eq!(response, json!({"project_count":36}));
    assert_eq!(
        store.dispatch("project_page", json!({"page":1})).unwrap()["page"],
        0
    );
    assert!(
        store
            .dispatch("load_versioned", json!({"id":p["id"],"optional":true}))
            .unwrap()
            .is_null()
    );
    let saved = store
        .dispatch(
            "save_project",
            json!({"project": Project::default(),"compact":true}),
        )
        .unwrap();
    assert_eq!(saved["project_count"], 37);
    assert!(saved.get("projects").is_none());
    assert!(saved["saved_at"].is_string());
}

#[test]
fn initial_database_is_complete_and_user_changes_survive_reopening() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open_legacy(dir.path()).unwrap();
    let initial = store
        .dispatch("bootstrap", json!({"compact":true}))
        .unwrap();
    drop(store);
    let db = Connection::open(dir.path().join("visionselect.sqlite")).unwrap();
    let check: String = db
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .unwrap();
    assert_eq!(check, "ok");
    let count: u64 = db
        .query_row("SELECT COUNT(*) FROM hardware", [], |row| row.get(0))
        .unwrap();
    assert_eq!(
        count,
        vision_core::catalog::built_in().unwrap().len() as u64
    );
    assert_eq!(
        initial["counts"]
            .as_object()
            .unwrap()
            .values()
            .map(|v| v.as_u64().unwrap())
            .sum::<u64>(),
        count
    );
    db.execute(
        "DELETE FROM hardware WHERE id=(SELECT id FROM hardware LIMIT 1)",
        [],
    )
    .unwrap();
    drop(db);
    drop(Store::open_legacy(dir.path()).unwrap());
    let db = Connection::open(dir.path().join("visionselect.sqlite")).unwrap();
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM hardware", [], |row| row
            .get::<_, u64>(0))
            .unwrap(),
        count - 1
    );
}

#[cfg(windows)]
#[test]
fn bundled_seed_matches_the_dynamic_catalog_and_never_overwrites_an_existing_database() {
    let dir = tempfile::tempdir().unwrap();
    let seed = Store::compressed_seed().unwrap();
    let truncated = &seed[..seed.len() - 4];
    assert!(Store::open_with_seed(dir.path(), Some(truncated)).is_err());
    assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    let mut store = Store::open_with_seed(dir.path(), Some(&seed)).unwrap();
    let project = Project::default();
    store.save(&project).unwrap();
    drop(store);
    let control = tempfile::tempdir().unwrap();
    drop(Store::open_legacy(control.path()).unwrap());
    let db = Connection::open(dir.path().join("visionselect.sqlite")).unwrap();
    db.execute(
        "ATTACH DATABASE ?1 AS reference",
        [control.path().join("visionselect.sqlite").to_str().unwrap()],
    )
    .unwrap();
    for table in ["hardware", "metadata"] {
        for (a, b) in [("main", "reference"), ("reference", "main")] {
            let sql = format!(
                "SELECT count(*) FROM (SELECT * FROM {a}.{table} EXCEPT SELECT * FROM {b}.{table})"
            );
            assert_eq!(db.query_row(&sql, [], |r| r.get::<_, i64>(0)).unwrap(), 0);
        }
    }
    assert_eq!(
        db.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
    db.execute("DELETE FROM hardware WHERE manufacturer='Basler'", [])
        .unwrap();
    drop(db);
    let mut reopened = Store::open_with_seed(dir.path(), Some(truncated)).unwrap();
    let page = reopened
        .dispatch("catalog", json!({"kind":"camera","manufacturer":"Basler"}))
        .unwrap();
    assert_eq!(page["total"], 0);
    let loaded = reopened
        .dispatch("load_project", json!({"id":project.id}))
        .unwrap();
    assert_eq!(loaded, json!(project));
}
