"""Check Studio frontend skill wiring; never claims visual or runtime quality."""
from __future__ import annotations

import argparse
from pathlib import Path
import re
import sys
import tempfile
import unittest

NAME = "studio-frontend-design"
CANONICAL = f".agents/skills/{NAME}/SKILL.md"
ADAPTER = f".claude/skills/{NAME}/SKILL.md"
TOKEN_FILE = "apps/web/src/styles.css"


def validate(root: Path) -> list[str]:
    """Return deterministic diagnostics for this repository's two-field skill format."""
    errors: list[str] = []

    def read(relative: str) -> str:
        path = root / relative
        try:
            # Project-local real files only, not external or user-level skills.
            if not path.resolve().is_relative_to(root) or path.is_symlink():
                raise ValueError("outside project or symlink")
            content = path.read_text(encoding="utf-8")
            if not content.strip():
                errors.append(f"Empty/whitespace-only required project file: {relative}")
                return ""
            return content
        except (OSError, ValueError):
            errors.append(f"Missing/unreadable project file: {relative}")
            return ""

    for relative in (CANONICAL, ADAPTER):
        content = read(relative)
        if not content:
            continue
        # Intentionally support only simple unquoted single-line name/description:
        # no YAML dependency, opaque executable fields, or provider-only metadata.
        lines = content.splitlines()
        if len(lines) < 5 or lines[0] != "---" or lines[3] != "---":
            errors.append(f"{relative}: expected name and description frontmatter")
            continue
        match_name = re.fullmatch(r"name: ([a-z0-9]+(?:-[a-z0-9]+)*)", lines[1])
        match_desc = re.fullmatch(r"description: (.+)", lines[2])
        if not match_name or match_name[1] != Path(relative).parent.name or len(match_name[1]) > 64:
            errors.append(f"{relative}: invalid skill name")
        if not match_desc or not 1 <= len(match_desc[1].strip()) <= 1024:
            errors.append(f"{relative}: invalid skill description")
        body = "\n".join(lines[4:]).strip()
        if not body:
            errors.append(f"{relative}: empty procedure")
        references = (
            (CANONICAL, "DESIGN.md") if relative == ADAPTER
            else ("DESIGN.md", TOKEN_FILE, "390", "768", "1280", "1440", "HOLD")
        )
        for token in references:
            if token not in body:
                errors.append(f"{relative}: missing {token}")
    for relative in ("AGENTS.md", "CLAUDE.md"):
        content = read(relative)
        for token in (CANONICAL, "DESIGN.md"):
            if content and token not in content:
                errors.append(f"{relative}: missing {token}")
    design = read("DESIGN.md")
    if design and TOKEN_FILE not in design:
        errors.append(f"DESIGN.md: missing canonical token file {TOKEN_FILE}")
    if design and "Fluent 2" not in design:
        errors.append("DESIGN.md: missing designated primary Fluent 2 reference")
    for relative in ("docs/design-system.md", "docs/ui-principles.md",
                     "docs/design-directions.md", "apps/web/src/theme-hud.css"):
        read(relative)
    css = read(TOKEN_FILE)
    if css:
        # Validate names and the canonical :root block, not token values.
        # The actual scale belongs solely to DESIGN.md and the stylesheets.
        match = re.search(r":root\s*\{([^}]*)\}", css, re.DOTALL)
        if match is None:
            errors.append(f"{TOKEN_FILE}: missing :root token block")
        else:
            for token in ("--space-0", "--layout-gutter", "--layout-inset",
                          "--panel-padding", "--panel-gap", "--stack-gap"):
                if not re.search(rf"(?m)^\s*{re.escape(token)}\s*:", match[1]):
                    errors.append(f"{TOKEN_FILE}: missing :root {token}")
    return errors


class ValidationTests(unittest.TestCase):
    def fixture(self, root: Path) -> None:
        frontmatter = f"---\nname: {NAME}\ndescription: QA fixture\n---\n"
        files = {
            CANONICAL: frontmatter + f"Read DESIGN.md and {TOKEN_FILE}. 390 768 1280 1440 HOLD.",
            ADAPTER: frontmatter + f"Read DESIGN.md and {CANONICAL}.",
            "AGENTS.md": f"Read DESIGN.md and {CANONICAL}.",
            "CLAUDE.md": f"Read DESIGN.md and {CANONICAL}.",
            "DESIGN.md": f"Fluent 2; token file {TOKEN_FILE}.",
            "docs/design-system.md": "Product intent",
            "docs/ui-principles.md": "Product workflow",
            "docs/design-directions.md": "Product direction",
            "apps/web/src/theme-hud.css": ":root { --accent: blue; }",
            TOKEN_FILE: ":root { --space-0: 0; --layout-gutter: 16px; "
                        "--layout-inset: 16px; --panel-padding: 20px; "
                        "--panel-gap: 16px; --stack-gap: 12px; }",
        }
        # The contract requires definitions to start their own lines.
        files[TOKEN_FILE] = files[TOKEN_FILE].replace("; ", ";\n").replace("{ ", "{\n")
        for name, content in files.items():
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding="utf-8")

    def test_complete_fixture_passes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            self.fixture(root)
            self.assertEqual(validate(root), [])

    def test_required_files_empty_whitespace_or_missing(self) -> None:
        for relative in (CANONICAL, ADAPTER, "DESIGN.md", "AGENTS.md", "CLAUDE.md",
                         TOKEN_FILE, "docs/design-system.md", "docs/ui-principles.md",
                         "docs/design-directions.md", "apps/web/src/theme-hud.css"):
            for value in ("", "  \n\t", None):
                with self.subTest(relative=relative, value=value):
                    with tempfile.TemporaryDirectory() as tmp:
                        root = Path(tmp).resolve()
                        self.fixture(root)
                        if value is None:
                            (root / relative).unlink()
                        else:
                            (root / relative).write_text(value, encoding="utf-8")
                        errors = validate(root)
                        self.assertTrue(any(relative in e for e in errors), errors)

    def test_missing_required_token_and_link(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            self.fixture(root)
            (root / TOKEN_FILE).write_text(":root { --space-0: 0; }", encoding="utf-8")
            (root / "AGENTS.md").write_text("Unrelated instructions", encoding="utf-8")
            errors = validate(root)
            self.assertTrue(any("--layout-gutter" in e for e in errors), errors)
            self.assertTrue(any("AGENTS.md: missing" in e for e in errors), errors)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--root", type=Path, default=Path(__file__).resolve().parents[4],
        help="Studio repository root (default: location of this skill)",
    )
    parser.add_argument("--self-test", action="store_true",
                        help="run deterministic required-file and wiring tests")
    args = parser.parse_args(argv)
    if args.self_test:
        suite = unittest.defaultTestLoader.loadTestsFromTestCase(ValidationTests)
        return 0 if unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful() else 1
    errors = validate(args.root.resolve())
    if errors:
        for error in errors:
            print(f"FAIL: {error}", file=sys.stderr)
        print("HOLD: frontend design skill wiring incomplete.", file=sys.stderr)
        return 1
    print("PASS: project skill metadata, adapters, design and token paths.")
    print("NOT VERIFIED: provider discovery, rendered UI, accessibility, tests/build.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
