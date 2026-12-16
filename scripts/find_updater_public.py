"""Find public key files matching the updater trust root without opening private keys."""
import argparse
import base64
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PUBLIC_KEY = ROOT / "src-tauri/updater.pub"
SKIP = {".git", ".ssh", ".aws", ".gnupg", "node_modules", "target", "__pycache__"}


def public_key(path):
    """Accept either a Minisign public key or its Tauri base64 wrapper."""
    data = path.read_bytes().strip()
    if b"\n" not in data:
        data = base64.b64decode(data, validate=True)
    lines = data.splitlines()
    if len(lines) != 2 or not lines[0].startswith(b"untrusted comment:"):
        raise ValueError("Invalid Minisign public key")
    key = base64.b64decode(lines[1], validate=True)
    if len(key) != 42 or not key.startswith(b"Ed"):
        raise ValueError("Unexpected updater key format")
    return key


def candidates(roots):
    for root in roots:
        if root.is_symlink():
            continue
        if root.is_file():
            yield root
            continue
        for folder, dirs, files in os.walk(root):
            dirs[:] = [name for name in dirs if name not in SKIP]
            for name in files:
                if name.lower().endswith(".pub"):
                    yield Path(folder) / name


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("paths", nargs="*", type=Path, help="Public key files or directories to check")
    args = parser.parse_args()
    home = Path.home()
    roots = args.paths or [
        home / ".tauri", home / ".config/tauri", home / ".config/mcplink",
        home / ".local/share/mcplink", home / "Library/Application Support/mcplink",
        home / "Library/Application Support/io.mcplink.desktop", ROOT / "private_keys",
        ROOT / ".local", ROOT / "artifacts/releases",
    ]
    expected = public_key(PUBLIC_KEY)
    found = False
    for path in candidates(roots):
        if path.suffix.lower() != ".pub" or path.is_symlink():
            continue
        try:
            if path.samefile(PUBLIC_KEY) or not path.is_file() or path.stat().st_size > 8192:
                continue
            if public_key(path) != expected:
                continue
        except (ValueError, OSError):
            continue
        found = True
        pair = path.with_suffix("")
        print("Matching public key:", path)
        print("Adjacent candidate exists:", not pair.is_symlink() and pair.is_file())
    if not found:
        print("No matching public key found. A standalone private key may still exist.")
    print("Confirm any candidate by signing a test file and verifying it against src-tauri/updater.pub.")


if __name__ == "__main__":
    main()
