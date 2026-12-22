use serde_json::{Value, json};
use std::{sync::OnceLock, time::Instant};

pub struct Startup {
    start: Instant,
    pub database: OnceLock<u64>,
    pub webview: OnceLock<u64>,
    pub navigation: OnceLock<u64>,
    pub document: OnceLock<u64>,
    pub ready: OnceLock<u64>,
    #[cfg(windows)]
    splash: OnceLock<std::sync::mpsc::Sender<()>>,
}

impl Startup {
    pub fn new() -> Self {
        Self {
            start: Instant::now(),
            database: OnceLock::new(),
            webview: OnceLock::new(),
            navigation: OnceLock::new(),
            document: OnceLock::new(),
            ready: OnceLock::new(),
            #[cfg(windows)]
            splash: OnceLock::new(),
        }
    }

    pub fn mark(&self, stage: &OnceLock<u64>) -> u64 {
        *stage.get_or_init(|| self.start.elapsed().as_millis() as u64)
    }

    #[cfg(windows)]
    pub fn show_loading(&self, directory: Option<std::path::PathBuf>) {
        self.splash.get_or_init(|| crate::splash::start(directory));
    }

    #[cfg(windows)]
    pub fn dismiss(&self) {
        if let Some(splash) = self.splash.get() {
            let _ = splash.send(());
        }
    }

    pub fn snapshot(&self) -> Value {
        json!({
            "database": self.database.get(),
            "webview": self.webview.get(),
            "navigation": self.navigation.get(),
            "document": self.document.get(),
            "ready": self.ready.get()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stages_are_optional_and_first_event_wins() {
        // 不在测试中启动窗口。
        let startup = Startup {
            start: Instant::now(),
            database: OnceLock::from(42),
            webview: OnceLock::new(),
            navigation: OnceLock::new(),
            document: OnceLock::new(),
            ready: OnceLock::new(),
            #[cfg(windows)]
            splash: OnceLock::new(),
        };
        assert_eq!(startup.mark(&startup.database), 42);
        assert_eq!(startup.snapshot()["database"], 42);
        assert!(startup.snapshot()["ready"].is_null());
    }
}
