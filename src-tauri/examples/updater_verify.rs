#[cfg(any(windows, target_os = "macos"))]
fn main() {
    use mcplink_desktop::update_signature;
    use std::{fs, path::Path};
    let result = (|| -> Result<serde_json::Value, String> {
        let args: Vec<_> = std::env::args().skip(1).collect();
        if !matches!(args.len(), 4 | 6) {
            return Err(
                "Usage: updater_verify PUBLIC_KEY FILE SIGNATURE VERSION [TARGET JSON]".into(),
            );
        }
        let key = fs::read_to_string(&args[0]).map_err(|_| "Cannot read public key")?;
        let bytes = fs::read(&args[1]).map_err(|_| "Cannot read update package")?;
        let signature = fs::read_to_string(&args[2]).map_err(|_| "Cannot read signature")?;
        let version = args[3].parse().map_err(|_| "Invalid version")?;
        update_signature::verify(&bytes, &signature, &key, &version)?;
        if args.len() == 6 {
            let target = &args[4];
            let name = match target.as_str() {
                "darwin-aarch64" => format!("mcplink_update_{version}_aarch64.app.tar.gz"),
                "windows-x86_64" => format!("mcplink_{version}_x64-setup.exe"),
                _ => return Err("Unknown release target".into()),
            };
            let manifest: serde_json::Value =
                serde_json::from_slice(&fs::read(&args[5]).map_err(|_| "Cannot read metadata")?)
                    .map_err(|_| "Invalid metadata")?;
            let entry = &manifest["platforms"][target];
            let url =
                format!("https://github.com/sw897/mcplink/releases/download/v{version}/{name}");
            if key.trim() != mcplink_desktop::UPDATE_PUBLIC_KEY.trim()
                || Path::new(&args[1]).file_name() != Some(name.as_ref())
                || manifest["version"] != args[3]
                || entry["url"] != url
                || entry["signature"] != signature.trim()
                || entry["sha256"] != update_signature::sha256(&bytes)
                || entry["size"].as_u64() != Some(bytes.len() as u64)
                || bytes.is_empty()
                || bytes.len() as u64 > mcplink_desktop::update_catalog::MAX_PACKAGE_BYTES
            {
                return Err("Release identity or package metadata mismatch".into());
            }
        }
        Ok(
            serde_json::json!({"verified":true,"version":args[3],"name":Path::new(&args[1]).file_name().map(|n|n.to_string_lossy().into_owned()),"sha256":update_signature::sha256(&bytes),"bytes":bytes.len()}),
        )
    })();
    match result {
        Ok(value) => println!("{value}"),
        Err(error) => {
            println!("{}", serde_json::json!({"error":error}));
            std::process::exit(2);
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn main() {
    eprintln!("Updater release verification is supported on macOS and Windows");
    std::process::exit(2);
}
