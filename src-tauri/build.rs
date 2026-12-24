fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        // 同时兼容使用 4 KB 与 16 KB 内存页的安卓设备。
        println!("cargo:rustc-link-arg=-Wl,-z,max-page-size=16384");
        println!("cargo:rustc-link-arg=-Wl,-z,common-page-size=16384");
    }
    println!("cargo:rerun-if-changed=../resources/data");
    println!("cargo:rerun-if-changed=../crates/vision-core/data");
    let path = std::path::Path::new("data/catalog.sqlite");
    vision_core::catalog_pack::publish(
        path,
        vision_core::catalog_pack::INITIAL_VERSION,
        vision_core::catalog::built_in().expect("读取官方资料失败"),
    )
    .expect("生成独立资料包失败");
    tauri_build::build();
}
