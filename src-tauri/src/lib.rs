use serde_json::Value;
use std::{io::Write, sync::Arc};
use tauri::Manager;
use vision_core::{
    model::{Kind, Project},
    store::Store,
};
#[cfg(windows)]
mod splash;
mod startup;
mod timing;
use startup::StoreState;
use timing::Startup;

#[tauri::command]
fn finish_startup(window: tauri::WebviewWindow, timing: tauri::State<'_, Arc<Startup>>) -> Value {
    if window.label() == "main" {
        timing.mark(&timing.ready);
        #[cfg(windows)]
        timing.dismiss();
    }
    timing.snapshot()
}

fn import_bytes(path: &str) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let path = std::path::Path::new(path);
    let extension = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !["xlsx", "xls", "csv", "json", "db", "sqlite"].contains(&extension.as_str()) {
        return Err("请选择 Excel、CSV、三维 JSON 或旧数据库文件".into());
    }
    let file = std::fs::File::open(path).map_err(|e| format!("无法读取文件：{e}"))?;
    let metadata = file.metadata().map_err(|e| e.to_string())?;
    const LIMIT: u64 = 32 * 1024 * 1024;
    if !metadata.is_file() {
        return Err("请拖入文件，不是文件夹".into());
    }
    if metadata.len() > LIMIT {
        return Err("文件超过 32 MB 限制".into());
    }
    let mut bytes = Vec::new();
    file.take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > LIMIT {
        return Err("文件超过 32 MB 限制".into());
    }
    Ok(bytes)
}
fn read_import_path(path: &str) -> Result<Value, String> {
    use base64::Engine;
    let bytes = import_bytes(path)?;
    let path = std::path::Path::new(path);
    Ok(
        serde_json::json!({"size":bytes.len(),"name":path.file_name().unwrap_or_default().to_string_lossy(),"content":base64::engine::general_purpose::STANDARD.encode(bytes)}),
    )
}

fn read_table_path(path: &str, mut payload: Value) -> Result<(Value, String, usize), String> {
    use base64::Engine;
    let bytes = import_bytes(path)?;
    let size = bytes.len();
    let mut encoding = "Excel".to_string();
    if payload["format"] == "csv" {
        let auto = payload["encoding"] == "auto";
        let decoder =
            if payload["encoding"] == "gb18030" || auto && std::str::from_utf8(&bytes).is_err() {
                encoding_rs::GB18030
            } else {
                encoding_rs::UTF_8
            };
        encoding = decoder.name().into();
        let text = decoder
            .decode_without_bom_handling_and_without_replacement(&bytes)
            .ok_or("所选编码无法读取文件，请切换编码")?;
        payload["content"] = Value::String(text.into_owned());
    } else {
        payload["content"] = Value::String(base64::engine::general_purpose::STANDARD.encode(bytes))
    }
    Ok((payload, encoding, size))
}
#[tauri::command]
async fn inspect_hardware_path(
    state: tauri::State<'_, Arc<StoreState>>,
    path: String,
    payload: Value,
) -> Result<Value, String> {
    let store = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (payload, encoding, size) = read_table_path(&path, payload)?;
        let mut result = store.dispatch("table_session", payload)?;
        result["encoding"] = Value::String(encoding);
        result["size"] = Value::from(size);
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn read_hardware_import_file(path: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || read_import_path(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn request(
    state: tauri::State<'_, Arc<StoreState>>,
    operation: String,
    payload: Value,
) -> Result<Value, String> {
    let store = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.dispatch(&operation, payload))
        .await
        .map_err(|e| e.to_string())?
}
fn project_export_body(project: &Project, format: &str) -> Result<String, String> {
    project.validate()?;
    match format {
        "project" => project.export_json(),
        "report" => vision_core::engine::report(project),
        _ => Err("不支持的导出类型".into()),
    }
}

#[tauri::command]
async fn export_file(
    app: tauri::AppHandle,
    path: String,
    project: Project,
    format: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let body = project_export_body(&project, &format)?;
        write_document(&app, &path, &body)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn hardware_template_body(kind: Kind) -> String {
    let header = vision_core::table_import::fields(kind)
        .iter()
        .map(|f| f.key)
        .collect::<Vec<_>>()
        .join(",");
    format!("\u{feff}{header}\r\n")
}

#[tauri::command]
async fn export_hardware_template(
    app: tauri::AppHandle,
    path: String,
    kind: Kind,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        write_document(&app, &path, &hardware_template_body(kind))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn export_hardware_data(
    app: tauri::AppHandle,
    path: String,
    body: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = match body {
            None => vision_core::hardware_template::workbook().map_err(|e| e.to_string())?,
            Some(text) => text.into_bytes(),
        };
        write_bytes(&app, &path, &bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}
fn write_document(app: &tauri::AppHandle, path: &str, body: &str) -> Result<(), String> {
    write_bytes(app, path, body.as_bytes())
}
fn write_bytes(_app: &tauri::AppHandle, path: &str, body: &[u8]) -> Result<(), String> {
    #[cfg(target_os = "android")]
    if path.starts_with("content://") {
        use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};
        let uri: FilePath = path.parse().map_err(|e| format!("保存地址无效：{e}"))?;
        let mut options = OpenOptions::new();
        options.read(false).write(true).truncate(true);
        let mut file = _app
            .fs()
            .open(uri, options)
            .map_err(|e| format!("无法打开保存文件：{e}"))?;
        file.write_all(body)
            .and_then(|_| file.flush())
            .map_err(|e| format!("写入文件失败：{e}"))?;
        return Ok(());
    }
    write_export(path, body)
}

fn write_export(path: &str, body: impl AsRef<[u8]>) -> Result<(), String> {
    let target = std::path::Path::new(path);
    let parent = target.parent().ok_or("导出路径无效")?;
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    file.write_all(body.as_ref()).map_err(|e| e.to_string())?;
    file.as_file().sync_all().map_err(|e| e.to_string())?;
    file.persist(target).map_err(|e| e.to_string())?;
    Ok(())
}
#[tauri::command]
fn close_mobile_app(_app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        _app.exit(0);
        Ok(())
    }
    #[cfg(not(target_os = "android"))]
    Err("此操作仅用于安卓应用".into())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let timing = Arc::new(Startup::new());
    tauri::Builder::default()
        .manage(timing)
        .setup(|app| {
            let timing = app.state::<Arc<Startup>>();
            timing.mark(&timing.webview);
            Ok(())
        })
        .on_page_load(|webview, payload| {
            if webview.label() == "main" {
                let timing = webview.state::<Arc<Startup>>();
                timing.mark(match payload.event() {
                    tauri::webview::PageLoadEvent::Started => &timing.navigation,
                    tauri::webview::PageLoadEvent::Finished => &timing.document,
                });
            }
        })
        // 必须在创建 WebView 之前注册；首次建库可能慢于前端加载。
        .manage(Arc::new(StoreState::default()))
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        // 插件在配置窗口创建之前初始化，让数据库和 WebView 并行启动。
        .plugin(
            tauri::plugin::Builder::<_>::new("vision-store")
                .setup(|app, _| {
                    let state = app.state::<Arc<StoreState>>().inner().clone();
                    let timing = app.state::<Arc<Startup>>().inner().clone();
                    #[cfg(not(target_os = "android"))]
                    let package = app
                        .path()
                        .resource_dir()
                        .map(|dir| dir.join("data/catalog.sqlite"))
                        .map_err(|e| e.to_string());
                    #[cfg(target_os = "android")]
                    let assets = app.clone();
                    let directory = match std::env::var_os("VISIONSELECT_DATA_DIR") {
                        Some(path) => Ok(std::path::PathBuf::from(path)),
                        None => app.path().app_data_dir().map_err(|e| e.to_string()),
                    };
                    #[cfg(windows)]
                    timing.show_loading(directory.as_ref().ok().cloned());
                    tauri::async_runtime::spawn_blocking(move || {
                        state.initialize(|| {
                            let path = directory?;
                            #[cfg(not(target_os = "android"))]
                            {
                                let package = package?;
                                vision_core::catalog_pack::set_legacy_package(&package);
                                Store::open_catalog(&path, &package)
                            }
                            #[cfg(target_os = "android")]
                            {
                                use tauri_plugin_fs::FsExt;
                                let package = path.join("data/catalog.sqlite");
                                if !package.exists() {
                                    std::fs::create_dir_all(path.join("data"))
                                        .map_err(|e| e.to_string())?;
                                    let bytes = assets
                                        .fs()
                                        .read(
                                            assets
                                                .path()
                                                .resource_dir()
                                                .map_err(|e| e.to_string())?
                                                .join("data/catalog.sqlite"),
                                        )
                                        .map_err(|e| e.to_string())?;
                                    std::fs::write(&package, bytes).map_err(|e| e.to_string())?;
                                }
                                vision_core::catalog_pack::set_legacy_package(&package);
                                Store::open_catalog(&path, &package)
                            }
                        });
                        timing.mark(&timing.database);
                    });
                    Ok(())
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            request,
            finish_startup,
            export_file,
            export_hardware_template,
            export_hardware_data,
            close_mobile_app,
            inspect_hardware_path,
            read_hardware_import_file
        ])
        .run(tauri::generate_context!())
        .expect("无法启动 VisionSelect 应用");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn export_file(path: String, project: Project, format: String) -> Result<(), String> {
        write_export(&path, &project_export_body(&project, &format)?)
    }

    fn export_hardware_template(path: String, kind: Kind) -> Result<(), String> {
        write_export(&path, hardware_template_body(kind))
    }

    #[test]
    fn hardware_templates_save_utf8_bom_headers_for_each_kind() {
        let dir = tempfile::tempdir().unwrap();
        for kind in Kind::ALL {
            let path = dir.path().join(format!("{}导入模板.csv", kind.title()));
            std::fs::write(&path, "旧模板").unwrap();
            export_hardware_template(path.to_string_lossy().into_owned(), kind).unwrap();
            let bytes = std::fs::read(&path).unwrap();
            assert!(bytes.starts_with(&[0xef, 0xbb, 0xbf]));
            let body = String::from_utf8(bytes).unwrap();
            let headers = vision_core::table_import::fields(kind)
                .iter()
                .map(|f| f.key)
                .collect::<Vec<_>>()
                .join(",");
            assert_eq!(body, format!("\u{feff}{headers}\r\n"));
        }
        let missing = dir.path().join("不存在的目录").join("模板.csv");
        assert!(
            export_hardware_template(missing.to_string_lossy().into_owned(), Kind::Camera).is_err()
        );
    }

    #[test]
    fn native_table_path_decodes_utf8_gbk_and_excel() {
        let dir = tempfile::tempdir().unwrap();
        let csv = dir.path().join("测试.csv");
        for (encoding, bytes) in [
            ("UTF-8", "厂家,型号".as_bytes().to_vec()),
            (
                "gb18030",
                encoding_rs::GB18030.encode("厂家,型号").0.to_vec(),
            ),
        ] {
            std::fs::write(&csv, bytes).unwrap();
            let (payload, label, _) = read_table_path(
                csv.to_str().unwrap(),
                serde_json::json!({"format":"csv","encoding":"auto"}),
            )
            .unwrap();
            assert_eq!(label, encoding);
            assert_eq!(payload["content"], "厂家,型号");
        }
        let path = dir.path().join("模板.xlsx");
        std::fs::write(&path, vision_core::hardware_template::workbook().unwrap()).unwrap();
        let (payload, _, _) = read_table_path(
            path.to_str().unwrap(),
            serde_json::json!({"format":"excel","kind":"lens","sheet":"成像镜头"}),
        )
        .unwrap();
        assert_eq!(
            vision_core::table_import::inspect(&payload).unwrap()["mapping"][0],
            "model"
        );
    }
    #[test]
    fn dropped_import_file_preserves_bytes_and_rejects_invalid_inputs() {
        use base64::Engine;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("中文参数.CSV");
        let bytes = b"model,manufacturer\ntest,vendor";
        std::fs::write(&path, bytes).unwrap();
        let result = read_import_path(path.to_str().unwrap()).unwrap();
        assert_eq!(result["name"], "中文参数.CSV");
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(result["content"].as_str().unwrap())
                .unwrap(),
            bytes
        );
        let unsupported = dir.path().join("程序.exe");
        std::fs::write(&unsupported, bytes).unwrap();
        assert!(read_import_path(unsupported.to_str().unwrap()).is_err());
        assert!(read_import_path(dir.path().to_str().unwrap()).is_err());
        let large = dir.path().join("超大.csv");
        std::fs::File::create(&large)
            .unwrap()
            .set_len(32 * 1024 * 1024 + 1)
            .unwrap();
        assert!(
            read_import_path(large.to_str().unwrap())
                .unwrap_err()
                .contains("32 MB")
        );
    }

    #[test]
    fn native_export_roundtrips_and_replaces_existing_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir
            .path()
            .join("中文工程方案.json")
            .to_string_lossy()
            .into_owned();
        let mut project = Project::default();
        export_file(path.clone(), project.clone(), "project".into()).unwrap();
        let actual: Project =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(actual, project);
        project.name = "更新后的方案".into();
        export_file(path.clone(), project.clone(), "project".into()).unwrap();
        let updated: Project =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(updated, project);
    }

    #[test]
    fn invalid_export_preserves_existing_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir
            .path()
            .join("已存在的文件.json")
            .to_string_lossy()
            .into_owned();
        std::fs::write(&path, "原始内容").unwrap();
        let mut project = Project::default();
        project.parameters.width = -1.;
        assert!(export_file(path.clone(), project, "project".into()).is_err());
        assert!(export_file(path.clone(), Project::default(), "unknown".into()).is_err());
        assert_eq!(std::fs::read_to_string(path).unwrap(), "原始内容");
    }

    #[test]
    fn native_report_exports_printable_chinese_document() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir
            .path()
            .join("校核记录.html")
            .to_string_lossy()
            .into_owned();
        export_file(path.clone(), Project::default(), "report".into()).unwrap();
        let text = std::fs::read_to_string(path).unwrap();
        assert!(text.contains("逐项校核") && text.contains("@media print"));
    }
}
