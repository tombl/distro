use portal_pc_waffle::{backend::ModuleExt as _, frontend::ModuleExt as _, Module};
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let a: Vec<_> = std::env::args().collect();
    let b = std::fs::read(&a[1])?;
    let mut m = Module::from_wasm_bytes(&b, &Default::default())?;
    if a.get(3).is_none() {
        m.expand_all_funcs()?;
    }
    std::fs::write(&a[2], m.to_wasm_bytes()?)?;
    Ok(())
}
