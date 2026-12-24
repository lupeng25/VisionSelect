use vision_core::{catalog, catalog_pack};
fn main() -> Result<(), String> {
    let mut args = std::env::args().skip(1);
    let path = args
        .next()
        .unwrap_or_else(|| "target/catalog.sqlite".into());
    let version = args
        .next()
        .map(|v| v.parse::<i64>().map_err(|e| e.to_string()))
        .transpose()?
        .unwrap_or(catalog_pack::INITIAL_VERSION);
    let items = catalog::built_in()?;
    println!("发布资料库 {version}，共 {} 条，保存到 {path}", items.len());
    catalog_pack::publish(std::path::Path::new(&path), version, items)
}
