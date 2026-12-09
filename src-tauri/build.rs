fn main() {
    #[cfg(target_os = "macos")]
    {
        if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
            cc::Build::new()
                .file("src/ocr/macos_vision_ocr.m")
                .flag("-fobjc-arc")
                .compile("shibafont_macos_vision_ocr");
            println!("cargo:rustc-link-lib=framework=Vision");
            println!("cargo:rustc-link-lib=framework=CoreGraphics");
            println!("cargo:rustc-link-lib=framework=ImageIO");
            println!("cargo:rustc-link-lib=framework=Foundation");
            println!("cargo:rerun-if-changed=src/ocr/macos_vision_ocr.m");
        }
    }

    tauri_build::build()
}
