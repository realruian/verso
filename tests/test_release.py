import hashlib
import json
import posixpath
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = json.loads((ROOT / "extension/manifest.json").read_bytes())


def links(name, text):
    for target in re.findall(r'(?:\]\(|(?:src|srcset|href)=")([^"\s)]+)', text):
        url = urlsplit(target)
        if url.path and not url.scheme and not url.netloc:
            yield posixpath.normpath(posixpath.join(posixpath.dirname(name), unquote(url.path)))


class Distribution(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        shutil.copytree(ROOT / "extension", self.root / "extension")
        shutil.copy(ROOT / "LICENSE", self.root)
        for folder, pattern in [("docs", "*.md"), ("scripts", "*.py")]:
            (self.root / folder).mkdir()
            for path in (ROOT / folder).glob(pattern):
                shutil.copy(path, self.root / folder)

    def build(self, *args, error=None):
        result = subprocess.run([sys.executable, "-B", "scripts/package.py", *args],
                                cwd=self.root, text=True, capture_output=True)
        if error:
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(error, result.stderr)
            self.assertFalse((self.root / "dist").exists())
        else:
            self.assertEqual(result.returncode, 0, result.stderr)

    def test_tagged_zip_matches_checkout_and_includes_attributions(self):
        version = MANIFEST["version"]
        self.build("--tag", "v" + version)
        path = self.root / "dist" / f"Verso-{version}.zip"
        data = path.read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        self.assertEqual(path.with_suffix(".zip.sha256").read_text(), f"{digest}  {path.name}\n")
        with zipfile.ZipFile(path) as archive:
            names = archive.namelist()
            self.assertEqual(names, sorted(set(names)))
            self.assertEqual(json.loads(archive.read("manifest.json")), MANIFEST)
            expected = {"LICENSE", "docs/PRIVACY.md", "docs/BRAND.md", "docs/THIRD_PARTY_NOTICES.md"}
            for name in set(names) - expected:
                self.assertEqual(archive.read(name), (self.root / "extension" / name).read_bytes())
            for name in expected:
                original = (self.root / name).read_bytes()
                self.assertEqual(archive.read(name), original.replace(b"](../extension/", b"](../"))
            notice = "docs/THIRD_PARTY_NOTICES.md"
            cited = set(links(notice, archive.read(notice).decode()))
            vendors = {name.split("/")[1] for name in names if name.startswith("vendor/")}
            for vendor in vendors:
                self.assertTrue(any(n.startswith(f"vendor/{vendor}/LICENSE") for n in cited), vendor)
            for name in names:
                if name.endswith(".md"):
                    for target in links(name, archive.read(name).decode()):
                        self.assertIn(target, names, name)
        self.build()
        self.assertEqual(path.read_bytes(), data)

    def test_bad_tag_unlisted_resource_and_private_file_stop_packaging(self):
        self.build("--tag", MANIFEST["version"], error="Release tag")
        extra = self.root / "extension/shared/new.js"
        extra.write_text("void 0;")
        self.build(error="shared/new.js")
        extra.unlink()
        (self.root / "config.local.js").touch()
        self.build(error="Private file")

    def test_no_private_links_or_embedded_keys(self):
        link = self.root / "alias"
        link.symlink_to(self.root / "LICENSE")
        self.build(error="Symlink")
        link.unlink()
        value = "sk-" + "x" * 24
        (self.root / "demo.txt").write_text(value)
        failure = subprocess.run([sys.executable, "-B", "scripts/check.py"],
                                 cwd=self.root, text=True, capture_output=True)
        self.assertNotEqual(failure.returncode, 0)
        self.assertIn("API token", failure.stderr)
        self.assertNotIn(value, failure.stdout + failure.stderr)


class PublicDocs(unittest.TestCase):
    def test_local_links(self):
        for path in [ROOT / "README.md", *(ROOT / ".github").glob("*.md"),
                     *(ROOT / "docs").rglob("*.md"), *(ROOT / "tests").rglob("*.md")]:
            for target in links(path.relative_to(ROOT).as_posix(), path.read_text(encoding="utf8")):
                with self.subTest(document=path.name, target=target):
                    self.assertTrue((ROOT / target).resolve().is_relative_to(ROOT))
                    self.assertTrue((ROOT / target).exists())

    def test_documented_access(self):
        notice = (ROOT / "docs/PRIVACY.md").read_text(encoding="utf8")
        self.assertIn("Verso " + MANIFEST["version"], notice)
        self.assertCountEqual(MANIFEST["permissions"],
                              ["activeTab", "contextMenus", "offscreen", "scripting", "storage"])
        for permission in MANIFEST["permissions"]:
            self.assertIn(f"`{permission}`", notice)
        self.assertCountEqual(MANIFEST["host_permissions"],
                              ["https://api.deepseek.com/*", "https://aihubmix.com/*", "https://*.aihubmix.com/*"])
        self.assertCountEqual(MANIFEST["optional_host_permissions"], ["https://*/*", "http://*/*"])
        self.assertFalse(MANIFEST.get("optional_permissions"))
        scripts = MANIFEST["content_scripts"]
        self.assertEqual(len(scripts), 1)
        self.assertCountEqual(scripts[0]["matches"], ["https://www.youtube.com/*", "https://m.youtube.com/*"])
        self.assertFalse(scripts[0].get("all_frames"))
        for match in scripts[0]["matches"]:
            self.assertIn(urlsplit(match).hostname, notice)
