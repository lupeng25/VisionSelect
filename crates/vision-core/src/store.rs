use crate::{Result, calculator, catalog, catalog_filter, engine, model::*};
use chrono::Utc;
mod backups;
mod catalog_index;
mod imports;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    path::{Path, PathBuf},
};

pub struct Store {
    connection: Connection,
    directory: PathBuf,
    indexes: std::collections::HashMap<Kind, catalog_index::CatalogIndex>,
    pending_import: Option<(String, Vec<Hardware>, i64)>,
}
impl Store {
    pub fn open(directory: &Path) -> Result<Self> {
        std::fs::create_dir_all(directory).map_err(|e| e.to_string())?;
        let mut connection =
            Connection::open(directory.join("visionselect.sqlite")).map_err(|e| e.to_string())?;
        connection
            .busy_timeout(std::time::Duration::from_secs(5))
            .map_err(|e| e.to_string())?;
        let version: u32 = connection
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .map_err(|e| e.to_string())?;
        if version > 1 {
            return Err("产品库版本较新，请更新应用后打开".into());
        }
        connection.execute_batch(
            "PRAGMA journal_mode=WAL;
             CREATE TABLE IF NOT EXISTS hardware(id TEXT PRIMARY KEY, kind TEXT NOT NULL, manufacturer TEXT NOT NULL, model TEXT NOT NULL, document TEXT NOT NULL);
             CREATE INDEX IF NOT EXISTS hardware_kind ON hardware(kind,manufacturer,model);
             CREATE INDEX IF NOT EXISTS hardware_order ON hardware(kind,manufacturer COLLATE NOCASE,model COLLATE NOCASE,id);
             CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, name TEXT NOT NULL, document TEXT NOT NULL, updated_at TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY, value TEXT);
             PRAGMA user_version=1;"
        ).map_err(|e|e.to_string())?;
        let seeded: bool = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM metadata WHERE key='seeded')",
                [],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        if !seeded {
            let items = catalog::built_in()?;
            let tx = connection.transaction().map_err(|e| e.to_string())?;
            for item in items {
                upsert(&tx, &item)?;
            }
            tx.execute("INSERT INTO metadata(key,value) VALUES('seeded','1')", [])
                .map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
        }
        // 旧用户库只在首次启动时写入过内置资料。新增厂家按批次补入，
        // 已存在的同名型号保持原记录，避免覆盖用户导入和已有方案快照。
        for (lens_batch, load) in [
            (
                "builtin_canrill_lenses_20260928",
                catalog::canrill_lenses as fn() -> Result<Vec<Hardware>>,
            ),
            ("builtin_mvotem_lenses_20260928", catalog::mvotem_lenses),
            ("builtin_guiguang_lenses_20260928", catalog::guiguang_lenses),
            (
                "builtin_verified_cameras_20260928",
                catalog::verified_cameras,
            ),
            (
                "builtin_verified_three_d_20260928",
                catalog::verified_three_d,
            ),
            (
                "builtin_hikrobot_cameras_20260928",
                catalog::hikrobot_cameras,
            ),
            ("builtin_daheng_cameras_20260928", catalog::daheng_cameras),
        ] {
            let applied: bool = connection
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM metadata WHERE key=?1)",
                    [lens_batch],
                    |row| row.get(0),
                )
                .map_err(|e| e.to_string())?;
            if applied {
                continue;
            }
            let tx = connection.transaction().map_err(|e| e.to_string())?;
            for item in load()? {
                tx.execute(
                    "INSERT OR IGNORE INTO hardware(id,kind,manufacturer,model,document) VALUES(?1,?2,?3,?4,?5)",
                    params![
                        item.id,
                        item.kind.key(),
                        item.manufacturer,
                        item.model,
                        serde_json::to_string(&item).map_err(|e| e.to_string())?
                    ],
                )
                .map_err(|e| e.to_string())?;
            }
            tx.execute(
                "INSERT INTO metadata(key,value) VALUES(?1,'1')",
                [lens_batch],
            )
            .map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
        }
        Ok(Self {
            connection,
            directory: directory.to_path_buf(),
            indexes: Default::default(),
            pending_import: None,
        })
    }
    pub fn dispatch(&mut self, operation: &str, payload: Value) -> Result<Value> {
        if let Some(result) = Self::compute(operation, &payload) {
            return result;
        }
        match operation {
            "bootstrap" => {
                let mut counts = BTreeMap::new();
                for kind in Kind::ALL {
                    let count: u32 = self
                        .connection
                        .query_row(
                            "SELECT COUNT(*) FROM hardware WHERE kind=?1",
                            [kind.key()],
                            |row| row.get(0),
                        )
                        .map_err(|e| e.to_string())?;
                    counts.insert(kind.key(), count);
                }
                Ok(
                    json!({"counts":counts,"projects":self.projects()?,"default_project":Project::default(),"data_directory":self.directory}),
                )
            }
            "catalog" => self.query(&payload),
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
                Ok(json!({"projects":self.projects()?,"saved_at":saved}))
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
                Ok(json!({"projects":self.projects()?}))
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
                self.save(&project)?;
                Ok(json!({"project":project,"projects":self.projects()?}))
            }
            "list_backups" => self.backups(),
            "restore_backup" => self.restore(&payload),
            "prune_backups" => self.prune(&payload),
            "import_preview" => self.preview(&payload),
            "table_import_inspect" => crate::table_import::inspect(&payload),
            "table_import_fields" => {
                let kind: Kind = serde_json::from_value(payload["kind"].clone())
                    .map_err(|_| "请选择硬件分类")?;
                serde_json::to_value(crate::table_import::fields(kind)).map_err(|e| e.to_string())
            }
            "table_import_preview" => self.preview_table(&payload),
            "import_commit" => self.commit(&payload),
            _ => Err("未知操作".into()),
        }
    }
    /// 无需访问数据库的请求可在取得全局存储锁之前处理。
    pub fn compute(operation: &str, payload: &Value) -> Option<Result<Value>> {
        let result = || -> Result<Value> {
            match operation {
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
            "evaluate" | "calculate_2d" | "export_project" | "report" => Some(result()),
            _ => None,
        }
    }
    pub fn projects(&self) -> Result<Vec<Value>> {
        let mut statement = self
            .connection
            .prepare("SELECT id,name,updated_at FROM projects ORDER BY updated_at DESC,id")
            .map_err(|e| e.to_string())?;
        statement.query_map([],|row| Ok(json!({"id":row.get::<_,String>(0)?,"name":row.get::<_,String>(1)?,"updated_at":row.get::<_,String>(2)?})))
            .map_err(|e|e.to_string())?.map(|r|r.map_err(|e|e.to_string())).collect()
    }
    pub fn save(&mut self, project: &Project) -> Result<()> {
        project.validate()?;
        self.connection.execute("INSERT INTO projects(id,name,document,updated_at) VALUES(?1,?2,?3,?4) ON CONFLICT(id) DO UPDATE SET name=excluded.name,document=excluded.document,updated_at=excluded.updated_at",
            params![project.id, project.name, serde_json::to_string(project).map_err(|e|e.to_string())?, Utc::now().to_rfc3339()]).map_err(|e|e.to_string())?;
        Ok(())
    }
    fn data_version(&self) -> Result<i64> {
        self.connection
            .query_row("PRAGMA data_version", [], |r| r.get(0))
            .map_err(|e| e.to_string())
    }
}
fn upsert(connection: &Connection, item: &Hardware) -> Result<()> {
    connection.execute("INSERT INTO hardware(id,kind,manufacturer,model,document) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(id) DO UPDATE SET manufacturer=excluded.manufacturer,model=excluded.model,document=excluded.document",
        params![item.id,item.kind.key(),item.manufacturer,item.model,serde_json::to_string(item).map_err(|e|e.to_string())?]).map_err(|e|e.to_string())?;
    Ok(())
}
fn parse_project(value: &Value) -> Result<Project> {
    let project: Project =
        serde_json::from_value(value.clone()).map_err(|e| format!("方案格式无效：{e}"))?;
    project.validate()?;
    Ok(project)
}
