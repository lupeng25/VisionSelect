//! 三个库共用连接和回滚日志，跨库迁移与恢复可一次提交。
use super::*;
use crate::catalog_pack::{LIMIT, Package};
use base64::Engine;
use rusqlite::TransactionBehavior;
use std::io::Write;

pub(super) fn attach(db: &Connection, dir: &Path) -> Result<()> {
    db.busy_timeout(std::time::Duration::from_secs(5))
        .map_err(db_error)?;
    db.execute_batch("PRAGMA trusted_schema=OFF")
        .map_err(db_error)?;
    for (sql, file) in [
        ("ATTACH ?1 AS plans", "projects.sqlite"),
        ("ATTACH ?1 AS official", "catalog.sqlite"),
    ] {
        db.execute(sql, [dir.join(file).to_string_lossy().as_ref()])
            .map_err(db_error)?;
    }
    Ok(())
}
pub(super) fn view(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TEMP VIEW hardware AS
        SELECT * FROM main.hardware UNION ALL
        SELECT d.* FROM official.devices d WHERE NOT EXISTS(SELECT 1 FROM main.hardware u WHERE u.id=d.id);").map_err(db_error)
}
const SCHEMA:&str="
CREATE TABLE main.hardware(id TEXT PRIMARY KEY, kind TEXT, manufacturer TEXT, model TEXT, document TEXT NOT NULL);
CREATE INDEX main.hardware_kind ON hardware(kind,manufacturer COLLATE NOCASE,model COLLATE NOCASE,id);
CREATE TABLE main.hardware_batches(id INTEGER PRIMARY KEY AUTOINCREMENT,created TEXT,label TEXT,count INTEGER,undone INTEGER NOT NULL DEFAULT 0);
CREATE TABLE main.hardware_changes(batch INTEGER,id TEXT,prior TEXT,after BLOB,PRIMARY KEY(batch,id)) WITHOUT ROWID;
CREATE TABLE main.metadata(key TEXT PRIMARY KEY,value TEXT);
INSERT INTO main.metadata VALUES('seeded','1');
CREATE TABLE plans.projects(id TEXT PRIMARY KEY,name TEXT NOT NULL,document TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE INDEX plans.projects_recent ON projects(updated_at DESC,id);
CREATE TABLE official.releases(version INTEGER PRIMARY KEY,digest TEXT NOT NULL);
CREATE TABLE official.state(current INTEGER NOT NULL,previous INTEGER);
CREATE TABLE official.records(version INTEGER,id TEXT,kind TEXT,manufacturer TEXT,model TEXT,document TEXT NOT NULL,PRIMARY KEY(version,id)) WITHOUT ROWID;
CREATE INDEX official.by_kind ON records(version,kind,manufacturer COLLATE NOCASE,model COLLATE NOCASE,id);
CREATE VIEW official.devices AS SELECT id,kind,manufacturer,model,document FROM records WHERE version=(SELECT current FROM state);
PRAGMA main.user_version=2;PRAGMA plans.user_version=2;PRAGMA official.user_version=2;";

fn migrate_legacy(db: &Connection) -> Result<()> {
    let version: i64 = db
        .query_row("PRAGMA old.user_version", [], |r| r.get(0))
        .map_err(db_error)?;
    let check: String = db
        .query_row("PRAGMA old.quick_check", [], |r| r.get(0))
        .map_err(db_error)?;
    if version != 1 || check != "ok" {
        return Err("旧库版本不兼容或完整性检查失败，原库已保留".into());
    }
    db.execute_batch("INSERT INTO main.hardware SELECT id,kind,manufacturer,model,document FROM old.hardware WHERE json_extract(document,'$.origin') IS NOT '内置资料';
        INSERT INTO plans.projects SELECT id,name,document,updated_at FROM old.projects;").map_err(db_error)?;
    if db.query_row("SELECT EXISTS(SELECT 1 FROM old.sqlite_schema WHERE type='table' AND name='hardware_batches')",[],|r|r.get::<_,bool>(0)).map_err(db_error)?{
        db.execute_batch("INSERT INTO main.hardware_batches SELECT * FROM old.hardware_batches;
        INSERT INTO main.hardware_changes SELECT * FROM old.hardware_changes;").map_err(db_error)?;
    }
    Ok(())
}

fn install(db: &Connection, pack: &Package, old: Option<i64>) -> Result<()> {
    if let Some(version) = old {
        if pack.version <= version {
            return Err("请选择版本号更高的官方资料包".into());
        }
        db.execute_batch(
            "DELETE FROM official.records WHERE version!=(SELECT current FROM official.state);
        DELETE FROM official.releases WHERE version!=(SELECT current FROM official.state);",
        )
        .map_err(db_error)?;
        db.execute(
            "UPDATE official.state SET previous=current,current=?1",
            [pack.version],
        )
        .map_err(db_error)?;
    } else {
        db.execute("INSERT INTO official.state VALUES(?1,NULL)", [pack.version])
            .map_err(db_error)?;
    }
    db.execute(
        "INSERT INTO official.releases VALUES(?1,?2)",
        params![pack.version, pack.digest],
    )
    .map_err(db_error)?;
    let mut insert = db
        .prepare("INSERT INTO official.records VALUES(?1,?2,?3,?4,?5,?6)")
        .map_err(db_error)?;
    for (h, doc) in &pack.docs {
        insert
            .execute(params![
                pack.version,
                h.id,
                h.kind.key(),
                h.manufacturer,
                h.model,
                doc
            ])
            .map_err(db_error)?;
    }
    Ok(())
}
fn state(db: &Connection) -> Result<(i64, Option<i64>)> {
    db.query_row("SELECT current,previous FROM official.state", [], |r| {
        Ok((r.get(0)?, r.get(1)?))
    })
    .map_err(db_error)
}
impl Store {
    pub fn open_catalog(directory: &Path, package: &Path) -> Result<Self> {
        std::fs::create_dir_all(directory).map_err(db_error)?;
        let mut db = Connection::open(directory.join("custom.sqlite")).map_err(db_error)?;
        attach(&db, directory)?;
        let versions = |conn: &Connection| -> Result<Vec<i64>> {
            ["main", "plans", "official"]
                .iter()
                .map(|name| {
                    conn.query_row(&format!("PRAGMA {name}.user_version"), [], |r| r.get(0))
                        .map_err(db_error)
                })
                .collect()
        };
        let current = versions(&db)?;
        if current == [0, 0, 0] {
            let pack = Package::read(package)
                .map_err(|e| format!("无法加载官方资料包 {}，{e}", package.display()))?;
            let old = directory.join("visionselect.sqlite");
            let legacy = old.try_exists().map_err(db_error)?;
            if legacy {
                let path = old
                    .to_string_lossy()
                    .replace('\\', "/")
                    .replace('%', "%25")
                    .replace('?', "%3F")
                    .replace('#', "%23");
                db.execute("ATTACH ?1 AS old", [format!("file:{path}?mode=ro")])
                    .map_err(db_error)?;
            }
            let tx = db
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(db_error)?;
            if versions(&tx)? == [0, 0, 0] {
                tx.execute_batch(SCHEMA).map_err(db_error)?;
                if legacy {
                    migrate_legacy(&tx)?;
                }
                install(&tx, &pack, None)?;
            }
            tx.commit().map_err(db_error)?;
            if legacy {
                db.execute_batch("DETACH old").map_err(db_error)?;
            }
        } else if current != [2, 2, 2] {
            return Err("用户库、方案库或官方库缺失或版本不兼容，请检查数据目录".into());
        }
        state(&db)?;
        view(&db)?;
        projects::register_search(&db)?;
        Ok(Self {
            connection: db,
            directory: directory.to_owned(),
            split: true,
            pending_catalog: None,
            indexes: Default::default(),
            report: None,
            pending_import: None,
        })
    }
    fn status(&self) -> Result<Value> {
        let (version, previous) = state(&self.connection)?;
        let count: usize = self
            .connection
            .query_row("SELECT count(*) FROM official.devices", [], |r| r.get(0))
            .map_err(db_error)?;
        Ok(json!({"version":version,"previous":previous,"count":count}))
    }
    pub(super) fn manage_catalog(&mut self, op: &str, p: &Value) -> Result<Value> {
        if !self.split {
            return Err("旧版库不支持独立更新".into());
        }
        if op == "catalog_status" {
            return self.status();
        }
        if op == "catalog_cancel" {
            if self
                .pending_catalog
                .as_ref()
                .is_some_and(|pack| p["digest"] == pack.digest)
            {
                self.pending_catalog = None;
            }
            return Ok(Value::Null);
        }
        if op == "catalog_preview" {
            self.pending_catalog = None;
            let data = p["content"]
                .as_str()
                .filter(|s| s.len() <= LIMIT.div_ceil(3) * 4)
                .ok_or("资料包为空或超过 40 MB")?;
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(data)
                .map_err(db_error)?;
            let mut f = tempfile::NamedTempFile::new_in(&self.directory).map_err(db_error)?;
            f.write_all(&bytes).map_err(db_error)?;
            let next = Package::read(f.path())?;
            let (version, _) = state(&self.connection)?;
            if next.version <= version {
                return Err("请选择版本号更高的官方资料包".into());
            }
            let mut query = self
                .connection
                .prepare("SELECT id FROM official.devices")
                .map_err(db_error)?;
            let mut old = query
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(db_error)?
                .collect::<rusqlite::Result<HashSet<_>>>()
                .map_err(db_error)?;
            let mut added = 0;
            for (h, _) in &next.docs {
                if !old.remove(&h.id) {
                    added += 1;
                }
            }
            let info = json!({"version":next.version,"previous":version,"digest":next.digest,"counts":next.counts,"count":next.docs.len(),"added":added,"removed":old.len()});
            self.pending_catalog = Some(next);
            return Ok(info);
        }
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let (current, previous) = state(&tx)?;
        if p["version"] != current {
            return Err("资料库已变化，请重新检查".into());
        }
        if op == "catalog_install" {
            let next = self
                .pending_catalog
                .as_ref()
                .filter(|n| p["digest"] == n.digest)
                .ok_or("请重新预览资料包")?;
            install(&tx, next, Some(current))?;
        } else {
            if previous.is_none() || p["previous"].as_i64() != previous {
                return Err("没有匹配的回滚版本".into());
            }
            tx.execute_batch("UPDATE official.state SET current=previous,previous=current")
                .map_err(db_error)?;
        }
        tx.commit().map_err(db_error)?;
        self.pending_catalog = None;
        self.indexes.clear();
        self.pending_import = None;
        self.report = None;
        self.status()
    }
}
