use serde_json::Value;
use std::{
    panic::{AssertUnwindSafe, catch_unwind},
    sync::{Arc, Condvar, Mutex},
    time::Duration,
};
use vision_core::store::{Store, StoreService};

/// 先注册空状态，再在后台建库。早到的请求在阻塞线程等待，不能阻塞 UI 线程。
#[derive(Default)]
pub(crate) struct StoreState {
    result: Mutex<Option<Result<Arc<StoreService>, String>>>,
    ready: Condvar,
}

impl StoreState {
    pub(crate) fn initialize(&self, open: impl FnOnce() -> Result<Store, String>) {
        let result = catch_unwind(AssertUnwindSafe(|| {
            open().and_then(StoreService::new).map(Arc::new)
        }))
        .unwrap_or_else(|_| Err("初始化线程发生异常，请重新启动应用".into()))
        .map_err(|error| format!("本地硬件库初始化失败：{error}"));
        *self.result.lock().unwrap_or_else(|e| e.into_inner()) = Some(result);
        self.ready.notify_all();
    }

    pub(crate) fn dispatch(&self, operation: &str, payload: Value) -> Result<Value, String> {
        if let Some(result) = Store::compute(operation, &payload) {
            return result;
        }
        self.dispatch_with_timeout(operation, payload, Duration::from_secs(120))
    }

    fn dispatch_with_timeout(
        &self,
        operation: &str,
        payload: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        let result = self.result.lock().map_err(|_| "数据访问锁异常")?;
        let (result, _) = self
            .ready
            .wait_timeout_while(result, timeout, |value| value.is_none())
            .map_err(|_| "数据访问锁异常")?;
        let store = result
            .as_ref()
            .ok_or("本地硬件库仍在初始化，请稍后点击重新连接")?
            .clone()?;
        drop(result);
        store.dispatch(operation, payload)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        sync::{Arc, mpsc},
        thread,
    };

    #[test]
    fn first_requests_wait_for_database_and_share_saved_state() {
        let dir = tempfile::tempdir().unwrap();
        let state = Arc::new(StoreState::default());
        let (sent, received) = mpsc::channel();
        let workers: Vec<_> = (0..3)
            .map(|_| {
                let state = state.clone();
                let sent = sent.clone();
                thread::spawn(move || {
                    let response = state.dispatch_with_timeout(
                        "bootstrap",
                        Value::Null,
                        Duration::from_secs(15),
                    );
                    sent.send(response).unwrap();
                })
            })
            .collect();
        assert!(received.recv_timeout(Duration::from_millis(50)).is_err());
        state.initialize(|| Store::open(dir.path()));
        for _ in 0..3 {
            let response = received
                .recv_timeout(Duration::from_secs(15))
                .unwrap()
                .unwrap();
            assert!(response["counts"]["camera"].as_u64().unwrap() > 0);
        }
        for worker in workers {
            worker.join().unwrap();
        }
        let project = vision_core::model::Project {
            name: "首次启动保存".into(),
            ..Default::default()
        };
        state
            .dispatch("save_project", serde_json::json!({"project":project}))
            .unwrap();
        drop(state);
        let reopened = StoreState::default();
        reopened.initialize(|| Store::open(dir.path()));
        let loaded = reopened
            .dispatch("load_project", serde_json::json!({"id":project.id}))
            .unwrap();
        assert_eq!(loaded["name"], "首次启动保存");
    }

    #[test]
    fn initialization_failure_wakes_waiting_requests() {
        let state = Arc::new(StoreState::default());
        let waiting = state.clone();
        let worker = thread::spawn(move || {
            waiting.dispatch_with_timeout("bootstrap", Value::Null, Duration::from_secs(5))
        });
        let dir = tempfile::tempdir().unwrap();
        let blocked = dir.path().join("被文件占用的目录");
        std::fs::write(&blocked, "保留原有文件").unwrap();
        state.initialize(|| Store::open(&blocked));
        assert!(
            worker
                .join()
                .unwrap()
                .unwrap_err()
                .contains("本地硬件库初始化失败")
        );
        assert_eq!(std::fs::read_to_string(blocked).unwrap(), "保留原有文件");
    }

    #[test]
    fn initialization_panic_is_reported_instead_of_waiting_forever() {
        let state = StoreState::default();
        state.initialize(|| panic!("模拟初始化异常"));
        assert!(
            state
                .dispatch("bootstrap", Value::Null)
                .unwrap_err()
                .contains("初始化线程发生异常")
        );
    }

    #[test]
    fn wait_timeout_can_retry_after_initialization() {
        let state = StoreState::default();
        assert!(
            state
                .dispatch_with_timeout("bootstrap", Value::Null, Duration::from_millis(5))
                .unwrap_err()
                .contains("仍在初始化")
        );
        let dir = tempfile::tempdir().unwrap();
        state.initialize(|| Store::open(dir.path()));
        assert!(state.dispatch("bootstrap", Value::Null).is_ok());
    }
}
