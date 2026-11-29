fn main() {
    println!("cargo:rerun-if-env-changed=ADR_UPDATER_PUBLIC_KEY");
    tauri_build::build()
}
