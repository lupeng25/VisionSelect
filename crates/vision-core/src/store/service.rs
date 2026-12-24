use super::*;
use std::sync::{Mutex, MutexGuard};

/// 桌面和开发服务共用请求分流。只读连接看到最近一次已提交的 WAL 快照。
pub struct StoreService {
    writer: Mutex<Store>,
    reader: Mutex<Store>,
    preview: Mutex<()>,
    table: Mutex<Option<(String, Kind, crate::table_import::Table)>>,
    progress: Mutex<Value>,
}

fn lock<T>(mutex: &Mutex<T>) -> Result<MutexGuard<'_, T>> {
    mutex.lock().map_err(|_| "数据访问锁异常".to_owned())
}

impl StoreService {
    pub fn new(writer: Store) -> Result<Self> {
        let directory = writer.directory.clone();
        let connection = Connection::open_with_flags(
            directory.join(if writer.split {
                "custom.sqlite"
            } else {
                "visionselect.sqlite"
            }),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .map_err(db_error)?;
        projects::register_search(&connection)?;
        if writer.split {
            split::attach(&connection, &directory)?;
            split::view(&connection)?;
        }
        let reader = Store {
            split: writer.split,
            pending_catalog: None,
            connection,
            directory,
            indexes: Default::default(),
            report: None,
            pending_import: None,
        };
        Ok(Self {
            writer: Mutex::new(writer),
            reader: Mutex::new(reader),
            preview: Mutex::new(()),
            table: Mutex::new(None),
            progress: Mutex::new(Value::Null),
        })
    }

    pub fn dispatch(&self, operation: &str, payload: Value) -> Result<Value> {
        if let Some(result) = Store::compute(operation, &payload) {
            return result;
        }
        match operation {
            "bootstrap" | "load_project" | "load_versioned" | "project_page" => {
                lock(&self.reader)?.dispatch(operation, payload)
            }
            "match_3d" | "scan_camera" => lock(&self.reader)?.dispatch(operation, payload),
            "catalog" => {
                // 常态复用写连接上的分类型缓存。批量写入期间用独立快照，不等待备份或提交。
                if let Ok(mut store) = self.writer.try_lock() {
                    return store.query(&payload);
                }
                lock(&self.reader)?.query(&payload)
            }
            "table_session" => {
                let _preview = lock(&self.preview)?;
                let kind: Kind =
                    serde_json::from_value(payload["kind"].clone()).map_err(|_| "请选择分类")?;
                let table = crate::table_import::read(&payload)?;
                let id = uuid::Uuid::new_v4().to_string();
                let mut result = crate::table_import::inspect_table(kind, &table)?;
                result["session"] = json!(id);
                *lock(&self.table)? = Some((id, kind, table));
                Ok(result)
            }
            "table_release" => {
                let _preview = lock(&self.preview)?;
                let mut active = lock(&self.table)?;
                if active
                    .as_ref()
                    .is_some_and(|(id, _, _)| payload["session"] == *id)
                {
                    *active = None;
                    let mut store = lock(&self.writer)?;
                    store.report = None;
                    store.pending_import = None;
                }
                Ok(Value::Null)
            }
            "table_row" => {
                let active = lock(&self.table)?;
                let (_, _, table) = active
                    .as_ref()
                    .filter(|(id, _, _)| payload["session"] == *id)
                    .ok_or("请重新打开表格")?;
                let row = payload["row"].as_u64().ok_or("缺少行号")? as usize;
                let i = table
                    .rows
                    .binary_search_by_key(&row, |(n, _)| *n)
                    .map_err(|_| "找不到原始行")?;
                Ok(json!(table.rows[i].1))
            }
            "table_import_preview" => {
                let _preview = lock(&self.preview)?;
                {
                    let mut writer = lock(&self.writer)?;
                    writer.pending_import = None;
                    writer.report = None;
                }
                let (items, errors) = if let Some(session) = payload.get("session") {
                    let active = lock(&self.table)?;
                    let (_, _, table) = active
                        .as_ref()
                        .filter(|(id, k, _)| session == id && payload["kind"] == k.key())
                        .ok_or("表格已过期，请重新打开")?;
                    crate::table_import::parse_table(&payload, table)?
                } else {
                    crate::table_import::parse(&payload)?
                };
                let mut store = lock(&self.writer)?;
                let version = store.data_version()?;
                store.merge(&payload, items, errors, version)
            }
            "hardware_preview" | "import_preview" | "restore_backup" => {
                let _preview = lock(&self.preview)?;
                lock(&self.writer)?.dispatch(operation, payload)
            }
            "import_progress" => Ok(lock(&self.progress)?.clone()),
            "import_commit" => {
                let mut store = lock(&self.writer)?;
                let result = store.commit(&payload, |phase, done, total| {
                    if let Ok(mut progress) = self.progress.lock() {
                        *progress = json!({"phase":phase,"done":done,"total":total});
                    }
                });
                *lock(&self.progress)? = Value::Null;
                result
            }
            _ => lock(&self.writer)?.dispatch(operation, payload),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        sync::{Arc, mpsc},
        thread,
        time::Duration,
    };
    #[test]
    fn readers_do_not_wait_for_the_writer_or_see_uncommitted_data() {
        let dir = tempfile::tempdir().unwrap();
        let service = Arc::new(StoreService::new(Store::open(dir.path()).unwrap()).unwrap());
        let mut writer = service.writer.lock().unwrap();
        let tx = writer.connection.transaction().unwrap();
        tx.execute("DELETE FROM official.records WHERE kind='camera'", [])
            .unwrap();
        let (send, recv) = mpsc::channel();
        let other = service.clone();
        let worker = thread::spawn(move || {
            let boot = other
                .dispatch("bootstrap", json!({"compact":true}))
                .unwrap();
            let cat = other.dispatch("catalog", json!({"kind":"camera"})).unwrap();
            let page = other.dispatch("project_page", json!({})).unwrap();
            send.send((boot, cat, page)).unwrap();
        });
        let (boot, cat, page) = recv.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(boot["counts"]["camera"].as_u64().unwrap() > 0);
        assert_eq!(boot["counts"]["camera"], cat["total"]);
        assert_eq!(page["total"], 0);
        tx.rollback().unwrap();
        worker.join().unwrap();
    }

    #[test]
    fn import_preserves_unaffected_cache_and_reports_real_progress() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Store::open(dir.path()).unwrap();
        for kind in ["camera", "lens"] {
            store.query(&json!({"kind":kind})).unwrap();
        }
        let preview=store.dispatch("import_preview", json!({"kind":"camera","format":"csv","content":"manufacturer,model,resolution_x\n测试厂商,PERF-X,1920"})).unwrap();
        let phases = std::cell::RefCell::new(vec![]);
        store
            .commit(&json!({"token":preview["token"]}), |phase, done, total| {
                phases.borrow_mut().push((phase.to_string(), done, total))
            })
            .unwrap();
        assert_eq!(
            phases.into_inner(),
            vec![
                ("backup".into(), 0, 1),
                ("writing".into(), 0, 1),
                ("committing".into(), 1, 1)
            ]
        );
        assert!(store.indexes.contains_key(&Kind::Lens));
        assert!(!store.indexes.contains_key(&Kind::Camera));
        assert_eq!(
            store
                .query(&json!({"kind":"camera","search":"PERF-X"}))
                .unwrap()["total"],
            1
        );
    }
}
