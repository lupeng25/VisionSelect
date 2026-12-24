use crate::{Result, calculator, catalog, catalog_filter, engine, model::*};
use chrono::Utc;
mod backups;
mod catalog_index;
mod history;
mod imports;
mod projects;
mod service;
mod split;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
pub use service::StoreService;
use std::{
    collections::{BTreeMap, HashSet},
    path::{Path, PathBuf},
};

pub struct Store {
    split: bool,
    pending_catalog: Option<crate::catalog_pack::Package>,
    connection: Connection,
    directory: PathBuf,
    indexes: std::collections::HashMap<Kind, catalog_index::CatalogIndex>,
    report: Option<imports::Report>,
    pending_import: Option<(String, std::sync::Arc<Vec<Hardware>>, i64)>,
}
impl Store {
    /// 开发 API 和核心库入口，桌面端用 open_catalog 传入安装资源。
    pub fn open(directory: &Path) -> Result<Self> {
        let package = if let Some(path) = std::env::var_os("VISIONSELECT_CATALOG") {
            PathBuf::from(path)
        } else {
            let path = directory.join("data/catalog.sqlite");
            if !path.is_file() && !directory.join("custom.sqlite").is_file() {
                crate::catalog_pack::publish(
                    &path,
                    crate::catalog_pack::INITIAL_VERSION,
                    catalog::built_in()?,
                )?;
            }
            path
        };
        Self::open_catalog(directory, &package)
    }
    /// 仅用于旧格式兼容测试，应用不再创建单库。
    #[doc(hidden)]
    pub fn open_legacy(directory: &Path) -> Result<Self> {
        #[cfg(windows)]
        {
            Self::open_with_seed(directory, None)
        }
        #[cfg(not(windows))]
        {
            std::fs::create_dir_all(directory).map_err(db_error)?;
            Self::open_file(directory, &directory.join("visionselect.sqlite"))
        }
    }

    // 预生成库仅用于首次建库。旧库（包括用户导入、备份恢复的库）仍按批次升级。
    #[cfg(windows)]
    pub fn open_with_seed(directory: &Path, seed: Option<&[u8]>) -> Result<Self> {
        std::fs::create_dir_all(directory).map_err(db_error)?;
        let path = directory.join("visionselect.sqlite");
        if !path.try_exists().map_err(db_error)? {
            Self::seed_new_database(directory, &path, seed)?;
        }
        Self::open_file(directory, &path)
    }

    fn open_file(directory: &Path, path: &Path) -> Result<Self> {
        let mut connection = Connection::open(path).map_err(db_error)?;
        connection
            .busy_timeout(std::time::Duration::from_secs(5))
            .map_err(|e| e.to_string())?;
        projects::register_search(&connection)?;
        let version: u32 = connection
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .map_err(|e| e.to_string())?;
        if version > 1 {
            return Err("产品库版本较新，请更新应用后打开".into());
        }
        connection
            .execute_batch("PRAGMA journal_mode=WAL;")
            .map_err(db_error)?;
        Self::migrate(&mut connection, version)?;
        Ok(Self {
            split: false,
            pending_catalog: None,
            connection,
            directory: directory.to_path_buf(),
            indexes: Default::default(),
            report: None,
            pending_import: None,
        })
    }

    // 构建时和开发模式共用迁移、修正与序列化逻辑，内存库不读取任何本地文件。
    #[cfg(windows)]
    fn builtin_database() -> Result<Connection> {
        let mut database = Connection::open_in_memory().map_err(db_error)?;
        Self::migrate(&mut database, 0)?;
        Ok(database)
    }

    #[cfg(windows)]
    pub fn compressed_seed() -> Result<Vec<u8>> {
        use std::io::Write;
        let database = Self::builtin_database()?;
        database.execute_batch("VACUUM").map_err(db_error)?;
        let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        encoder
            .write_all(&database.serialize(rusqlite::MAIN_DB).map_err(db_error)?)
            .map_err(db_error)?;
        encoder.finish().map_err(db_error)
    }

    #[cfg(windows)]
    fn seed_new_database(directory: &Path, path: &Path, seed: Option<&[u8]>) -> Result<()> {
        use std::io::{ErrorKind, Write};
        for suffix in ["-wal", "-shm", "-journal"] {
            if directory
                .join(format!("visionselect.sqlite{suffix}"))
                .try_exists()
                .map_err(db_error)?
            {
                return Ok(());
            }
        }
        let mut file = tempfile::NamedTempFile::new_in(directory).map_err(db_error)?;
        if let Some(seed) = seed {
            // 写完并验证 gzip 校验码之后才能发布，损坏或截断时只丢弃临时文件。
            let mut decoder = flate2::read::GzDecoder::new(seed);
            std::io::copy(&mut decoder, &mut file).map_err(db_error)?;
        } else {
            let database = Self::builtin_database()?;
            file.write_all(&database.serialize(rusqlite::MAIN_DB).map_err(db_error)?)
                .map_err(db_error)?;
        }
        file.as_file().sync_all().map_err(db_error)?;
        // 若另一个进程先完成，继续打开它发布的库，绝不替换。
        match file.persist_noclobber(path) {
            Ok(_) => Ok(()),
            Err(e) if e.error.kind() == ErrorKind::AlreadyExists => Ok(()),
            Err(e) => Err(db_error(e)),
        }
    }

    fn migrate(connection: &mut Connection, version: u32) -> Result<()> {
        // 新库的表、设备、补库标记原子提交。旧库只追加尚未执行的批次。
        let tx = connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(db_error)?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS hardware(id TEXT PRIMARY KEY, kind TEXT NOT NULL, manufacturer TEXT NOT NULL, model TEXT NOT NULL, document TEXT NOT NULL);
             CREATE INDEX IF NOT EXISTS hardware_kind ON hardware(kind,manufacturer,model);
             CREATE INDEX IF NOT EXISTS hardware_order ON hardware(kind,manufacturer COLLATE NOCASE,model COLLATE NOCASE,id);
             CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, name TEXT NOT NULL, document TEXT NOT NULL, updated_at TEXT NOT NULL);
             CREATE INDEX IF NOT EXISTS projects_recent ON projects(updated_at DESC,id);
             CREATE TABLE IF NOT EXISTS hardware_batches(id INTEGER PRIMARY KEY AUTOINCREMENT,created TEXT,label TEXT,count INTEGER,undone INTEGER NOT NULL DEFAULT 0);
             CREATE TABLE IF NOT EXISTS hardware_changes(batch INTEGER,id TEXT,prior TEXT,after BLOB,PRIMARY KEY(batch,id)) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY, value TEXT);"
        ).map_err(db_error)?;
        if version == 0 {
            tx.pragma_update(None, "user_version", 1)
                .map_err(db_error)?;
        }
        let applied = tx
            .prepare("SELECT key FROM metadata")
            .map_err(db_error)?
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(db_error)?
            .collect::<rusqlite::Result<HashSet<_>>>()
            .map_err(db_error)?;
        let fresh = !applied.contains("seeded");
        if fresh {
            for item in catalog::built_in()? {
                upsert(&tx, &item)?;
            }
            tx.execute("INSERT INTO metadata VALUES('seeded','1')", [])
                .map_err(db_error)?;
        }
        for &(key, load) in catalog::BATCHES {
            if applied.contains(key) {
                continue;
            }
            if !fresh {
                let mut insert=tx.prepare_cached("INSERT OR IGNORE INTO hardware(id,kind,manufacturer,model,document) VALUES(?1,?2,?3,?4,?5)").map_err(db_error)?;
                for item in load()? {
                    insert
                        .execute(params![
                            item.id,
                            item.kind.key(),
                            item.manufacturer,
                            item.model,
                            serde_json::to_string(&item).map_err(db_error)?
                        ])
                        .map_err(db_error)?;
                }
            }
            tx.execute("INSERT INTO metadata VALUES(?1,'1')", [key])
                .map_err(db_error)?;
        }
        tx.commit().map_err(db_error)
    }
    pub fn dispatch(&mut self, operation: &str, payload: Value) -> Result<Value> {
        if let Some(result) = Self::compute(operation, &payload) {
            return result;
        }
        match operation {
            "bootstrap" => {
                // 并行导入或恢复时，四类计数和方案摘要须属于同一份快照。
                let snapshot = self.connection.unchecked_transaction().map_err(db_error)?;
                let mut counts = BTreeMap::new();
                for kind in Kind::ALL {
                    let count: u32 = snapshot
                        .query_row(
                            "SELECT COUNT(*) FROM hardware WHERE kind=?1",
                            [kind.key()],
                            |row| row.get(0),
                        )
                        .map_err(|e| e.to_string())?;
                    counts.insert(kind.key(), count);
                }
                let mut result = self.project_summary(&payload)?;
                snapshot.commit().map_err(db_error)?;
                result["counts"] = json!(counts);
                let project = Project::default();
                if payload["evaluate_default"] == true {
                    result["default_evaluation"] = json!(engine::evaluate(&project)?);
                }
                result["default_project"] = json!(project);
                result["data_directory"] = json!(self.directory);
                Ok(result)
            }
            "project_page" => self.project_page(&payload),
            "catalog" => self.query(&payload),
            "match_3d" | "scan_camera" => self.scan_catalog(operation, &payload),
            "save_project" => {
                let project = parse_project(&payload["project"])?;
                let expected = payload["revision"].as_str();
                let now = Utc::now();
                let mut saved = now.to_rfc3339();
                if expected == Some(saved.as_str()) {
                    saved = (now + chrono::Duration::nanoseconds(1)).to_rfc3339();
                }
                let doc = serde_json::to_string(&project).map_err(|e| e.to_string())?;
                const UPDATE: &str = "UPDATE projects SET name=?2, document=?3, updated_at=?4 WHERE id=?1 AND updated_at=?5";
                const INSERT: &str = "INSERT OR IGNORE INTO projects (id,name,document,updated_at) VALUES (?1,?2,?3,?4)";
                let changed = match expected {
                    Some(rev) => self
                        .connection
                        .execute(UPDATE, params![project.id, project.name, doc, saved, rev]),
                    None => self
                        .connection
                        .execute(INSERT, params![project.id, project.name, doc, saved]),
                }
                .map_err(|e| e.to_string())?;
                if changed == 0 {
                    return Err("该方案已在其他窗口修改或删除。请另存副本或重新打开。".into());
                }
                let mut result = self.project_summary(&payload)?;
                result["saved_at"] = json!(saved);
                Ok(result)
            }
            "load_project" | "load_versioned" => {
                let id = payload["id"].as_str().ok_or("缺少方案标识")?;
                let body: Option<(String, String)> = self
                    .connection
                    .query_row(
                        "SELECT document,updated_at FROM projects WHERE id=?1",
                        [id],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                if body.is_none() && payload["optional"] == true {
                    return Ok(Value::Null);
                }
                let (body, revision) = body.ok_or("方案不存在")?;
                let project: Project = serde_json::from_str(&body).map_err(|e| e.to_string())?;
                project.validate()?;
                if operation == "load_versioned" {
                    return Ok(json!({"project":project,"revision":revision}));
                }
                serde_json::to_value(project).map_err(|e| e.to_string())
            }
            "delete_project" => {
                let id = payload["id"].as_str().ok_or("缺少方案标识")?;
                let changed = self
                    .connection
                    .execute(
                        "DELETE FROM projects WHERE id=?1 AND (?2 IS NULL OR updated_at=?2)",
                        params![id, payload["revision"].as_str()],
                    )
                    .map_err(|e| e.to_string())?;
                if changed == 0 {
                    return Err("该方案已在其他窗口修改或删除，请刷新列表。".into());
                }
                self.project_summary(&payload)
            }
            "import_project" => {
                let content = payload["content"].as_str().ok_or("缺少方案内容")?;
                if content.len() > 4 * 1024 * 1024 {
                    return Err("方案文件超过 4 MB 限制".into());
                }
                let mut project: Project =
                    serde_json::from_str(content.trim_start_matches('\u{feff}'))
                        .map_err(|e| format!("方案 JSON 无效：{e}"))?;
                project.validate()?;
                // 导入副本获得新标识，不覆盖本机已有方案。
                project.id = uuid::Uuid::new_v4().to_string();
                let saved = self.save_with_time(&project)?;
                let mut result = self.project_summary(&payload)?;
                result["project"] = json!(project);
                result["saved_at"] = json!(saved);
                Ok(result)
            }
            "catalog_status" | "catalog_cancel" | "catalog_preview" | "catalog_install"
            | "catalog_rollback" => self.manage_catalog(operation, &payload),
            "list_backups" => self.backups(),
            "restore_backup" => self.restore(&payload),
            "prune_backups" => self.prune(&payload),
            "import_preview" => self.preview(&payload),

            "table_import_fields" => {
                let kind: Kind = serde_json::from_value(payload["kind"].clone())
                    .map_err(|_| "请选择硬件分类")?;
                serde_json::to_value(crate::table_import::fields(kind)).map_err(|e| e.to_string())
            }
            "hardware_template_xlsx" => {
                use base64::Engine;
                Ok(json!(base64::engine::general_purpose::STANDARD.encode(
                    crate::hardware_template::workbook().map_err(db_error)?
                )))
            }
            "hardware_paste" => crate::table_import::paste(&payload),
            "import_page" => self.import_page(&payload),
            "hardware_history" => self.history(&payload),
            "hardware_undo" => self.undo(&payload),
            "hardware_remove" => self.remove_hardware(&payload),
            "hardware_export" => self.export_hardware(),
            "hardware_check" => self.check_hardware(&payload, false),
            "hardware_preview" => self.check_hardware(&payload, true),
            "table_import_preview" => self.preview_table(&payload),
            "import_commit" => self.commit(&payload, |_, _, _| {}),
            _ => Err("未知操作".into()),
        }
    }
    /// 无需访问数据库的请求可在取得全局存储锁之前处理。
    pub fn compute(operation: &str, payload: &Value) -> Option<Result<Value>> {
        let result = || -> Result<Value> {
            match operation {
                "table_import_inspect" => crate::table_import::inspect(payload),
                "calculate_3d" => crate::scan::calculate(payload),
                "calculate_2d" => {
                    let input: calculator::CalculationInput =
                        serde_json::from_value(payload["input"].clone())
                            .map_err(|e| format!("计算输入无效：{e}"))?;
                    serde_json::to_value(calculator::calculate(input)?).map_err(|e| e.to_string())
                }
                "evaluate" => {
                    let project: Project = serde_json::from_value(payload["project"].clone())
                        .map_err(|e| format!("方案格式无效：{e}"))?;
                    Ok(serde_json::to_value(engine::evaluate(&project)?)
                        .map_err(|e| e.to_string())?)
                }
                "export_project" => {
                    let project = parse_project(&payload["project"])?;
                    Ok(json!({"content":project.export_json()?}))
                }
                "report" => {
                    let project = parse_project(&payload["project"])?;
                    Ok(json!({"content":engine::report(&project)?}))
                }
                _ => unreachable!(),
            }
        };
        match operation {
            "table_import_inspect"
            | "evaluate"
            | "calculate_3d"
            | "calculate_2d"
            | "export_project"
            | "report" => Some(result()),
            _ => None,
        }
    }
    pub fn projects(&self) -> Result<Vec<Value>> {
        let mut statement = self
            .connection
            .prepare("SELECT id,name,updated_at FROM projects ORDER BY updated_at DESC,id")
            .map_err(|e| e.to_string())?;
        statement
            .query_map([], projects::project_row)
            .map_err(|e| e.to_string())?
            .map(|r| r.map_err(|e| e.to_string()))
            .collect()
    }
    pub fn save(&mut self, project: &Project) -> Result<()> {
        self.save_with_time(project).map(|_| ())
    }
    fn save_with_time(&mut self, project: &Project) -> Result<String> {
        let saved = Utc::now().to_rfc3339();
        project.validate()?;
        self.connection.execute("INSERT INTO projects(id,name,document,updated_at) VALUES(?1,?2,?3,?4) ON CONFLICT(id) DO UPDATE SET name=excluded.name,document=excluded.document,updated_at=excluded.updated_at",
            params![project.id, project.name, serde_json::to_string(project).map_err(|e|e.to_string())?, saved]).map_err(db_error)?;
        Ok(saved)
    }
    fn data_version(&self) -> Result<i64> {
        hardware_version(&self.connection, self.split)
    }
}
// 读连接分别观察两个硬件库的提交，切换官方版本无需改动用户库。
fn hardware_version(db: &Connection, split: bool) -> Result<i64> {
    let user: i64 = db
        .query_row("PRAGMA main.data_version", [], |r| r.get(0))
        .map_err(db_error)?;
    if !split {
        return Ok(user);
    }
    let official: i64 = db
        .query_row("PRAGMA official.data_version", [], |r| r.get(0))
        .map_err(db_error)?;
    Ok((user << 32) | (official & 0xffff_ffff))
}
fn db_error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn upsert(connection: &Connection, item: &Hardware) -> Result<()> {
    write_hardware(
        connection,
        item,
        &serde_json::to_string(item).map_err(db_error)?,
    )
}
const WRITE_HARDWARE: &str = "INSERT INTO main.hardware(id,kind,manufacturer,model,document) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(id) DO UPDATE SET manufacturer=excluded.manufacturer,model=excluded.model,document=excluded.document";
fn write_hardware(connection: &Connection, item: &Hardware, doc: &str) -> Result<()> {
    connection
        .prepare_cached(WRITE_HARDWARE)
        .map_err(db_error)?
        .execute(params![
            item.id,
            item.kind.key(),
            item.manufacturer,
            item.model,
            doc
        ])
        .map_err(|e| e.to_string())?;
    Ok(())
}
fn parse_project(value: &Value) -> Result<Project> {
    let project: Project =
        serde_json::from_value(value.clone()).map_err(|e| format!("方案格式无效：{e}"))?;
    project.validate()?;
    Ok(project)
}
