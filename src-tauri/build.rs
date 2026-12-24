fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        // 同时兼容使用 4 KB 与 16 KB 内存页的安卓设备。
        println!("cargo:rustc-link-arg=-Wl,-z,max-page-size=16384");
        println!("cargo:rustc-link-arg=-Wl,-z,common-page-size=16384");
    }
    println!("cargo:rustc-check-cfg=cfg(bundled_seed)");
    // 仅在 Windows 本机构建 Windows 桌面发行版时生成，避免增大移动端安装包。
    #[cfg(windows)]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("PROFILE").as_deref() == Ok("release")
    {
        println!("cargo:rerun-if-changed=../resources/data");
        let path = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap())
            .join("builtin.sqlite.gz");
        let bytes = vision_core::store::Store::compressed_seed().expect("生成内置产品库失败");
        std::fs::write(path, bytes).expect("写入内置产品库失败");
        println!("cargo:rustc-cfg=bundled_seed");
    }
    tauri_build::build();
}
