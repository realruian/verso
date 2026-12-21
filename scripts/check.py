"""Check the public working tree without printing potentially sensitive values."""

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EXTENSION = ROOT / "extension"

PRIVATE_NAME = re.compile(
    r"config\.local(?:\..*)?|.*\.local\.js|\.env(?:\..*)?|\.pack|\.npmrc|\.netrc|"
    r"\.ssh|\.aws|\.gnupg|\.pypirc|\.git-credentials|"
    r"id_(?:rsa|dsa|ecdsa|ed25519)|(?:credentials?|secrets?)(?:\..*)?|"
    r".*\.(?:pem|key|p8|p12|pfx|jks|keystore|crx|sig|asc|zip|sha256)",
    re.I,
)
SECRETS = {
    "private key": rb"-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----",
    "API token": rb"\b(?:sk-[\w-]{16,}|AIza[\w-]{30,}|gh[pousr]_[\w]{24,}|github_pat_\w{30,}|(?:AKIA|ASIA)[A-Z0-9]{16})",
    "literal credential": rb"""(?i)\b(?:aiKey|api[_-]?key|access[_-]?token|secret|password)['"]?\s*[:=]\s*['"][^'"\s]{16,}['"]""",
    "bearer token": rb"(?i)\bbearer\s+[\w./+=-]{16,}",
}


def check():
    def visit(directory):
        for entry in sorted(directory.iterdir()):
            relative = entry.relative_to(ROOT)
            if entry.is_symlink():
                raise SystemExit(f"Symlink is not allowed: {relative!r}")
            if relative.as_posix() in (".git", "dist"):
                continue
            if PRIVATE_NAME.fullmatch(entry.name):
                raise SystemExit(f"Private file or generated artifact: {relative!r}")
            if entry.is_dir():
                visit(entry)
                continue
            if not entry.is_file():
                raise SystemExit(f"Expected a regular file: {relative!r}")
            data = entry.read_bytes()
            if EXTENSION in entry.parents and entry.suffix in (".js", ".html"):
                if b"config.local.js" in data or re.search(rb"(?:Verso|\w+Translate)Local", data):
                    raise SystemExit(f"Local configuration reference: {relative!r}")
            for label, pattern in SECRETS.items():
                if re.search(pattern, data):
                    raise SystemExit(f"Possible {label}: {relative!r}")

    visit(ROOT)


if __name__ == "__main__":
    check()
    print("Public tree checks passed.")
