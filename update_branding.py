#!/usr/bin/env python3
"""
MiFox branding update script.

Edit product_name.py, then run this script from the root of a Firefox source tree
(or pass the path to the tree). It rewrites the branding locale files and NSIS
defines so the short name and full name come from the single source of truth.

Usage:
  python3 update_branding.py /path/to/firefox-source
  # or, if run from inside the source tree:
  python3 /path/to/update_branding.py .
"""

import os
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

if __name__ == "__main__":
    main()
