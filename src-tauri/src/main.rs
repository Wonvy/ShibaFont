#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Some(code) = shibafont_lib::maybe_run_elevated_worker_from_args() {
        std::process::exit(code);
    }
    shibafont_lib::run()
}
