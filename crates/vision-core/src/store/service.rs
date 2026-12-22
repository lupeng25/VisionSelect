use super::*;
use std::sync::{Mutex, MutexGuard};

/// 桌面和开发服务共用请求分流。只读连接看到最近一次已提交的 WAL 快照。
pub struct StoreService {
    writer: Mutex<Store>,
    reader: Mutex<Store>,
    preview: Mutex<()>,
    progress: Mutex<Value>,
}

fn lock<T>(mutex: &Mutex<T>) -> Result<MutexGuard<'_, T>> {
    mutex.lock().map_err(|_| "数据访问锁异常".to_owned())
}

impl StoreService {
    pub fn new(writer: Store) -> Result<Self> {
        let directory = writer.directory.clone();
        let connection = Connection::open_with_flags(
            directory.join("visionselect.sqlite"),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .map_err(db_error)?;
        projects::register_search(&connection)?;
        let reader = Store {
            connection,
            directory,
            indexes: Default::default(),
            pending_import: None,
        };
        Ok(Self {
            writer: Mutex::new(writer),
            reader: Mutex::new(reader),
            preview: Mutex::new(()),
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
            "catalog" => {
                // 常态复用写连接上的分类型缓存。批量写入期间用独立快照，不等待备份或提交。
                if let Ok(mut store) = self.writer.try_lock() {
                    return store.query(&payload);
                }
                lock(&self.reader)?.query(&payload)
            }
            "table_import_preview" => {
                let _preview = lock(&self.preview)?;
                lock(&self.writer)?.pending_import = None;
                let (items, errors) = crate::table_import::parse(&payload)?;
                let mut store = lock(&self.writer)?;
                let version = store.data_version()?;
                store.merge(&payload, items, errors, version)
            }
            "import_preview" | "restore_backup" => {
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
        tx.execute("DELETE FROM hardware WHERE kind='camera'", [])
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
