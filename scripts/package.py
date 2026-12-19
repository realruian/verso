"""Build a reproducible, unpackable Verso ZIP and its SHA-256 checksum."""

import argparse
import hashlib
import io
import json
import re
import sys
import zipfile

sys.dont_write_bytecode = True
from check import ROOT, check


# Never add files by walking the source tree. New runtime resources require review.
FILES = """
manifest.json
background.js content.js languages.js providers.js video-tracks.js
app.css appearance.js appearance-options.js preferences.js theme.js toolbar.js ui-icons.js
popup.css popup.html popup.js options.css options.html options.js scheme.html scheme.js
icons/icon-16.png icons/icon-32.png icons/icon-48.png icons/icon-128.png
icons/icon.svg icons/mark.svg icons/verso-tab-three.png
vendor/allura/allura.woff2 vendor/allura/LICENSE.txt
vendor/arc/components.css vendor/arc/foundation.css vendor/arc/LICENSE.txt vendor/arc/NOTICE.md
vendor/hugeicons/LICENSE.md vendor/hugeicons/README.md
LICENSE BRAND.md PRIVACY.md THIRD_PARTY_NOTICES.md
""".split()


def build(tag):
    check()
    manifest = json.loads((ROOT / "manifest.json").read_bytes())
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
        for name in sorted(FILES):
            path = ROOT / name
            if not path.is_file() or path.is_symlink() or path.stat().st_size == 0:
                raise SystemExit(f"Missing or invalid public file: {name}")
            info = zipfile.ZipInfo(name)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, path.read_bytes())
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
