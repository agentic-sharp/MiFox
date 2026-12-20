#!/usr/bin/env python3
"""
MiFox branding update script.

Edit product_name.py, then run this script from the root of a Firefox source tree
(or pass the path to the tree). It rewrites the branding locale files and NSIS
defines so the short name and full name come from the single source of truth.
It also copies mifox/video-downloader into browser/extensions and adds that
directory to DIRS in browser/extensions/moz.build.

Usage:
  python3 update_branding.py /path/to/firefox-source
  # or, if run from inside the source tree:
  python3 /path/to/update_branding.py .
"""

import os
import shutil
import sys
import re
from pathlib import Path

# Load the single source of truth (same directory as this script)
SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))
try:
    from product_name import (
        PRODUCT_NAME_SHORT,
        PRODUCT_NAME_FULL,
        VENDOR_SHORT_NAME,
        TRADEMARK_INFO,
    )
except ImportError:
    print("Error: could not import product_name.py from", SCRIPT_DIR)
    sys.exit(1)

def update_ftl(path: Path):
    if not path.exists():
        return False
    text = path.read_text(encoding="utf-8")
    # Replace the brand name assignments
    text = re.sub(
        r"^(-brand-shorter-name\s*=\s*).*$",
        rf"\1{PRODUCT_NAME_SHORT}",
        text,
        flags=re.MULTILINE,
    )
    text = re.sub(
        r"^(-brand-short-name\s*=\s*).*$",
        rf"\1{PRODUCT_NAME_SHORT}",
        text,
        flags=re.MULTILINE,
    )
    text = re.sub(
        r"^(-brand-shortcut-name\s*=\s*).*$",
        rf"\1{PRODUCT_NAME_SHORT}",
        text,
        flags=re.MULTILINE,
    )
    text = re.sub(
        r"^(-brand-full-name\s*=\s*).*$",
        rf"\1{PRODUCT_NAME_FULL}",
        text,
        flags=re.MULTILINE,
    )
    text = re.sub(
        r"^(-brand-product-name\s*=\s*).*$",
        rf"\1{PRODUCT_NAME_SHORT}",
        text,
        flags=re.MULTILINE,
    )
    text = re.sub(
        r"^(-vendor-short-name\s*=\s*).*$",
        rf"\1{VENDOR_SHORT_NAME}",
        text,
        flags=re.MULTILINE,
    )
    # Trademark line (best-effort)
    text = re.sub(
        r"^(trademarkInfo\s*=\s*).*$",
        rf"\1{TRADEMARK_INFO}",
        text,
        flags=re.MULTILINE,
    )
    path.write_text(text, encoding="utf-8")
    return True

def update_properties(path: Path):
    if not path.exists():
        return False
    text = path.read_text(encoding="utf-8")
    text = re.sub(
        r"^(brandShorterName\s*=\s*).*$",
        rf"\1{PRODUCT_NAME_SHORT}",
        text,
        flags=re.MULTILINE,
    )
    text = re.sub(
        r"^(brandShortName\s*=\s*).*$",
        rf"\1{PRODUCT_NAME_SHORT}",
        text,
        flags=re.MULTILINE,
    )
    text = re.sub(
        r"^(brandFullName\s*=\s*).*$",
        rf"\1{PRODUCT_NAME_FULL}",
        text,
        flags=re.MULTILINE,
    )
    path.write_text(text, encoding="utf-8")
    return True

def update_nsi(path: Path):
    if not path.exists():
        return False
    text = path.read_text(encoding="utf-8")
    text = re.sub(
        r'(!define\s+BrandFullNameInternal\s+").*(")',
        rf'\1{PRODUCT_NAME_FULL}\2',
        text,
    )
    text = re.sub(
        r'(!define\s+BrandFullName\s+").*(")',
        rf'\1{PRODUCT_NAME_FULL}\2',
        text,
    )
    path.write_text(text, encoding="utf-8")
    return True

def ensure_extension_dir(text, dir_name):
    match = re.search(r"DIRS\s*\+=\s*\[(.*?)\n\]", text, re.S)
    if not match:
        print("Error: DIRS list not found in browser/extensions/moz.build")
        sys.exit(1)
    body = match.group(1)
    if re.search(rf'["\']{re.escape(dir_name)}["\']', body):
        return text
    indent_match = re.search(r'\n([ \t]+)"', body)
    indent = indent_match.group(1) if indent_match else "    "
    insert_at = match.end(1)
    entry = f'\n{indent}"{dir_name}",'
    return text[:insert_at] + entry + text[insert_at:]

def install_video_downloader(root: Path):
    src = SCRIPT_DIR / "video-downloader"
    if not src.is_dir():
        print(f"Error: video downloader source not found at {src}")
        sys.exit(1)
    extensions = root / "browser" / "extensions"
    dest = extensions / "mifox-video-downloader"
    mozbuild = extensions / "moz.build"
    if not mozbuild.is_file():
        print(f"Error: {mozbuild} not found")
        sys.exit(1)
    shutil.copytree(src, dest, dirs_exist_ok=True)
    original = mozbuild.read_text(encoding="utf-8")
    updated = ensure_extension_dir(original, "mifox-video-downloader")
    if updated != original:
        mozbuild.write_text(updated, encoding="utf-8")
        print("Added mifox-video-downloader to browser/extensions/moz.build")
    else:
        print("browser/extensions/moz.build already lists mifox-video-downloader")
    print(f"Installed video downloader at {dest.relative_to(root)}")

def main():
    if len(sys.argv) < 2:
        print("Usage: python3 update_branding.py /path/to/firefox-source")
        sys.exit(1)

    root = Path(sys.argv[1]).resolve()
    branding = root / "browser" / "branding"
    if not branding.is_dir():
        print(f"Error: branding directory not found at {branding}")
        sys.exit(1)

    channels = ["official", "unofficial", "nightly", "aurora"]
    updated = []

    for channel in channels:
        base = branding / channel
        # Fluent
        ftl = base / "locales" / "en-US" / "brand.ftl"
        if update_ftl(ftl):
            updated.append(str(ftl.relative_to(root)))
        # Properties
        props = base / "locales" / "en-US" / "brand.properties"
        if update_properties(props):
            updated.append(str(props.relative_to(root)))
        # NSIS
        nsi = base / "branding.nsi"
        if update_nsi(nsi):
            updated.append(str(nsi.relative_to(root)))

    print(f"Updated {len(updated)} branding files from product_name.py:")
    for f in updated:
        print(f"  {f}")
    print(f"\nShort name : {PRODUCT_NAME_SHORT}")
    print(f"Full name  : {PRODUCT_NAME_FULL}")
    install_video_downloader(root)

if __name__ == "__main__":
    main()
