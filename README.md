# MiFox branding – single source of truth

## Files in this folder

- `product_name.py`  
  **Edit only this file.** It defines:
  - `PRODUCT_NAME_SHORT` = "MiFox"
  - `PRODUCT_NAME_FULL` = "MiFox Browser"
  - vendor and trademark strings

- `update_branding.py`  
  Build-time script. Run it against a Firefox source tree to rewrite the branding locale files and NSIS defines from the values in `product_name.py`. The same run copies `video-downloader/` to `browser/extensions/mifox-video-downloader` and adds `"mifox-video-downloader"` to `DIRS` in `browser/extensions/moz.build`.

- `video-downloader/`  
  Source for the built-in video downloader. The Firefox build does not see it until `update_branding.py` installs it.

## How to use

1. This repository is intended to become a full Firefox fork. Until the full source is present, the branding tools live under `mifox/`.

2. Once the Firefox tree is in place, run:
   ```bash
   python3 mifox/update_branding.py .
   ```

3. The script updates the branding files so that:
   - short / product name → **MiFox**
   - full name → **MiFox Browser**
   - `browser/extensions/moz.build` lists `mifox-video-downloader`

## Notes

- This covers the main UI-visible names that flow through Firefox’s branding system.
- Hard-coded “Firefox” strings that do not go through these branding files are left unchanged.
- Icons, the executable name, and installer artwork are separate and not touched by this script.

## Current values

- Short name: MiFox
- Full name: MiFox Browser
