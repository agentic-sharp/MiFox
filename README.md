# MiFox

This folder is the code you edit. It holds the product name, the branding script, and the built-in video downloader. Commit and push this repository. It does not contain the Firefox source, so the GitHub repository stays small.

The Firefox source is a separate local clone in the sibling `firefox/` folder. Builds run there. That clone is not pushed. Pushing it would put a copy of the Firefox source on GitHub.

## Files

- `product_name.py` defines the short name `MiFox`, the full name `MiFox Browser`, and the vendor and trademark strings.
- `update_branding.py` writes those names into a Firefox tree. It also copies `video-downloader/` to `browser/extensions/mifox-video-downloader` and adds that directory to `browser/extensions/moz.build`.
- `pre-build.zsh` runs `update_branding.py` against the sibling `firefox/` folder.
- `video-downloader/` is the built-in video downloader.

## Before a build

Edit files in this folder. Then apply them onto the Firefox clone:

```bash
/home/me/Documents/dev/MiFox/mifox/pre-build.zsh
```

You do not edit the copy inside `firefox/`, and you do not commit it.

Desktop and Android builds both run inside `firefox/`. Each target keeps its own object directory. Desktop uses `mozconfig-desktop` and `obj-desktop`.

```bash
cd /home/me/Documents/dev/MiFox/firefox
MOZCONFIG="$PWD/mozconfig-desktop" ./mach build faster
MOZCONFIG="$PWD/mozconfig-desktop" ./mach run
```

## Newer Firefox

Inside `firefox/`, pull from the Mozilla `upstream` remote. Then run `pre-build.zsh` again.

## Notes

- The script covers the main UI-visible names that flow through Firefox’s branding system.
- Hard-coded “Firefox” strings that do not go through these branding files are left unchanged.
- Icons, the executable name, and installer artwork are separate and not touched by this script.
