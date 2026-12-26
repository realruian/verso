"""Build a reproducible, unpackable Verso ZIP and its SHA-256 checksum."""

import argparse
import hashlib
import io
import json
import re
import sys
import zipfile

sys.dont_write_bytecode = True
from check import EXTENSION, ROOT, check


# Never add files by walking the source tree. New runtime resources require review.
RUNTIME = """
manifest.json
_locales/en/messages.json _locales/zh_CN/messages.json
background/background.js background/captions.js background/cache.js background/providers.js background/validation.js background/transport.js background/toolbar.js background/terminology.js
content/content.js content/segments.js content/video-tracks.js content/video-player.js content/video-probe.js content/video-visit.js content/youtube-switch.js content/youtube.js shared/inline.js
offscreen/scheme.html offscreen/scheme.js
options/options.css options/options.html options/options.js options/appearance-options.js
options/options-i18n.js options/config.js options/speed.js options/caption-sites.js
options/glossary-merge.js options/diagnostics.js
popup/popup.css popup/popup.html popup/popup.js
shared/app.css shared/appearance.js shared/glossary.js shared/languages.js shared/preferences.js shared/theme.js shared/ui-icons.js
icons/icon-16.png icons/icon-32.png icons/icon-48.png icons/icon-128.png
icons/radial-16.png icons/radial-24.png icons/radial-32.png icons/radial-48.png
icons/mark.svg icons/wordmark.svg icons/verso-tab-three.png
vendor/arc/components.css vendor/arc/foundation.css vendor/arc/LICENSE.txt vendor/arc/NOTICE.md
vendor/hugeicons/LICENSE.md vendor/hugeicons/README.md
""".split()
DOCUMENTS = ("LICENSE", "docs/BRAND.md", "docs/PRIVACY.md", "docs/THIRD_PARTY_NOTICES.md")


def build(tag):
    check()
    files = {p.relative_to(EXTENSION).as_posix() for p in EXTENSION.rglob("*")
             if p.is_file() and p.name not in {".DS_Store", "Thumbs.db"}
             and "_metadata" not in p.relative_to(EXTENSION).parts}
    unlisted = sorted(files.difference(RUNTIME))
    if unlisted:
        raise SystemExit(f"Extension files missing from RUNTIME: {unlisted!r}")
    manifest = json.loads((EXTENSION / "manifest.json").read_bytes())
    version = manifest.get("version")
    number = r"(?:0|[1-9][0-9]{0,4})"
    if (not isinstance(version, str) or not re.fullmatch(rf"{number}\.{number}\.{number}", version)
            or not 0 < max(map(int, version.split("."))) <= 65535):
        raise SystemExit("Expected manifest.version in X.Y.Z format.")
    if tag is not None and tag != f"v{version}":
        raise SystemExit(f"Release tag must be exactly v{version}.")

    output = io.BytesIO()
    # Stored entries avoid differences between zlib versions. ZipInfo starts at
    # 1980-01-01, independent of the checkout time, host OS, timezone and umask.
    with zipfile.ZipFile(output, "w") as archive:
        for name in sorted([*RUNTIME, *DOCUMENTS]):
            path = (ROOT if name in DOCUMENTS else EXTENSION) / name
            if not path.is_file() or path.is_symlink() or path.stat().st_size == 0:
                raise SystemExit(f"Missing or invalid public file: {name}")
            info = zipfile.ZipInfo(name)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            data = path.read_bytes()
            if name in DOCUMENTS:
                # The extension directory itself becomes the root of the ZIP.
                data = data.replace(b"](../extension/", b"](../")
            archive.writestr(info, data)
    return f"Verso-{version}.zip", output.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tag", help="Require a GitHub tag matching v<manifest.version>")
    name, data = build(parser.parse_args().tag)
    checksum = f"{hashlib.sha256(data).hexdigest()}  {name}\n"
    dist = ROOT / "dist"
    dist.mkdir(exist_ok=True)
    for filename, blob in [(name, data), (name + ".sha256", checksum.encode("ascii"))]:
        path = dist / filename
        if path.is_symlink():
            raise SystemExit(f"Cannot write to a symlink: {path}")
        path.write_bytes(blob)
        print(f"dist/{filename}")


if __name__ == "__main__":
    main()
