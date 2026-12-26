"""Review changed CSS/inline-style literal lengths (bounded diff context, not a full parser)."""
from __future__ import annotations

import argparse
from dataclasses import dataclass
from pathlib import Path
import re
import sys
import unittest

# Design rules only. Grid tracks, transforms and media features are not declarations here.
PROPERTIES = (
    r"(?:margin|padding)(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?"
    r"|(?:row-|column-)?gap"
    r"|border(?:-(?:top-left|top-right|bottom-left|bottom-right|start-start|start-end|end-start|end-end))?-radius"
    r"|font-size|(?:min-|max-)?(?:width|height|inline-size|block-size)"
)
CSS_DECL = re.compile(rf"(?<![\w-])(?P<prop>{PROPERTIES})\s*:\s*(?P<value>[^;}}]+)")
LENGTH = re.compile(
    r"(?<![\w.-])(?P<number>[+-]?(?:\d+(?:\.\d*)?|\.\d+))"
    r"(?:px|rem|em|ch|ex|cap|ic|lh|rlh|pt|pc|cm|mm|in|q)\b", re.I
)
REACT_DECL = re.compile(
    r"(?<![\w])(?P<prop>[a-z][A-Za-z0-9]*)\s*:\s*"
    r"(?P<value>\"[^\"\n]*\"|'[^'\n]*'|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?![\w.]))"
)
CAMEL = re.compile(r"[A-Z]")
EXCEPTION = re.compile(r"/\*\s*design-token-exception:\s*([^*\n]+?)\s*\*/")
COMMENT = re.compile(r"/\*.*?\*/")
HUNK = re.compile(r"^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")


@dataclass(frozen=True)
class Finding:
    path: str
    line: int
    property: str
    value: str


def raw_lengths(value: str) -> bool:
    return any(float(match["number"]) != 0 for match in LENGTH.finditer(value))


def relevant(path: str) -> bool:
    return path.startswith("apps/web/src/") and path.endswith((".css", ".tsx", ".jsx"))


def review_line(
    path: str, line: int, source: str, *, inline_style: bool = False
) -> list[Finding]:
    exception = EXCEPTION.search(source)
    if source.lstrip().startswith(("/*", "*", "//", "<!--")):
        return []
    source = COMMENT.sub("", source)
    result: list[Finding] = []
    if path.endswith(".css"):
        if source.lstrip().startswith(("@media", "@container", "@supports")):
            # Responsive feature queries are geometry, not design declarations.
            source = source.partition("{")[2]
        for m in CSS_DECL.finditer(source):
            if raw_lengths(m["value"]):
                result.append(Finding(path, line, m["prop"], m["value"].strip()))
    elif inline_style or re.search(r"\bstyle\s*=\s*\{\s*\{", source):
        # A literal in a JSX inline style object with start marker present in this
        # diff hunk. Dynamic TS expressions and CSS-in-JS remain manual review.
        for m in REACT_DECL.finditer(source):
            prop = CAMEL.sub(lambda x: "-" + x[0].lower(), m["prop"])
            if not re.fullmatch(PROPERTIES, prop):
                continue
            value = m["value"]
            if value.startswith(("'", '"')):
                bad = raw_lengths(value[1:-1])
            else:
                bad = float(value) != 0
            if bad:
                result.append(Finding(path, line, prop, value))
    # One scoped exception cannot hide multiple separate raw declarations.
    if exception and exception[1].strip() and len(result) == 1:
        return []
    return result


def scan(diff: str) -> list[Finding]:
    path = ""
    line = 0
    in_hunk = False
    old_remaining = new_remaining = 0
    findings: list[Finding] = []
    inline_style = False
    pending_css = ""
    for source in diff.splitlines():
        if source.startswith("diff --git "):
            path = ""
            in_hunk = False
            inline_style = False
            pending_css = ""
        elif not in_hunk and source.startswith("+++ b/"):
            path = source[6:].split("\t", 1)[0]
        elif match := HUNK.match(source):
            old_remaining = int(match[1] or "1")
            line = int(match[2])
            new_remaining = int(match[3] or "1")
            in_hunk = True
            inline_style = False
            pending_css = ""
        elif in_hunk and source.startswith(("+", " ")):
            added = source.startswith("+")
            content = source[1:]
            if relevant(path):
                if path.endswith(".css"):
                    # A direct split declaration, where the previous hunk line
                    # contained only the design property and colon.
                    joined = pending_css + " " + content if pending_css else content
                    if added:
                        findings.extend(review_line(path, line, joined))
                    pending_css = content.strip() if re.fullmatch(
                        rf"\s*(?:{PROPERTIES})\s*:\s*", content
                    ) else ""
                else:
                    if re.search(r"\bstyle\s*=\s*\{\s*\{", content):
                        inline_style = True
                    if added:
                        findings.extend(review_line(path, line, content,
                                                    inline_style=inline_style))
                    if re.search(r"\}\s*\}", content):
                        inline_style = False
            line += 1
            if not added:
                old_remaining -= 1
            new_remaining -= 1
        elif in_hunk and source.startswith("-"):
            old_remaining -= 1
        elif in_hunk and not source.startswith("\\"):
            in_hunk = False
        if in_hunk and old_remaining <= 0 and new_remaining <= 0:
            in_hunk = False
    return findings


class GuardTests(unittest.TestCase):
    def lines(self, *lines: str, path: str = "apps/web/src/example.css") -> list[Finding]:
        old = sum(x.startswith(("-", " ")) for x in lines)
        new = sum(x.startswith(("+", " ")) for x in lines)
        return scan(f"diff --git a/{path} b/{path}\n--- a/{path}\n+++ b/{path}\n@@ -1,{old} +7,{new} @@\n" + "\n".join(lines))

    def test_design_lengths(self) -> None:
        found = self.lines("+ .x { padding: 12px; border-radius: 0.7rem; font-size: 1em; min-height: 38px; }")
        self.assertEqual([x.property for x in found], ["padding", "border-radius", "font-size", "min-height"])
        self.assertTrue(all(x.line == 7 for x in found))

    def test_logical_and_fallback_lengths(self) -> None:
        found = self.lines("+ margin-inline-start: var(--space, 8px); gap: clamp(4px, 2vw, 20px);")
        self.assertEqual([x.property for x in found], ["margin-inline-start", "gap"])

    def test_tokens_and_geometry(self) -> None:
        self.assertFalse(self.lines("+ padding: var(--space-8); gap: 0; width: 100%; height: 40vh; border-radius: 0px;"))
        self.assertFalse(self.lines("+ --space-8: 8px; --control-height: 32px;"))
        self.assertFalse(self.lines("+ @media (max-width: 768px) {"))
        self.assertTrue(self.lines("+ @media (max-width: 768px) { .x { padding: 8px; } }"))
        self.assertFalse(self.lines("+ aspect-ratio: 16/9; transform: translateX(20px);"))

    def test_documented_exception(self) -> None:
        self.assertFalse(self.lines("+ width: 1920px; /* design-token-exception: canvas intrinsic export width */"))
        self.assertTrue(self.lines("+ width: 1920px; /* design-token-exception: */"))
        self.assertFalse(self.lines("+ /* margin: 12px; reference note */"))
        self.assertEqual(len(self.lines("+ padding: 8px; margin: 4px; /* design-token-exception: one reason */")), 2)

    def test_changed_lines_only(self) -> None:
        self.assertFalse(self.lines(" .legacy { padding: 12px; }", "- gap: 8px;", "+ gap: var(--space-8);"))
        self.assertFalse(self.lines("+ padding: 8px;", path="docs/example.css"))

    def test_inline_literal(self) -> None:
        path = "apps/web/src/Example.tsx"
        found = self.lines("+ <div style={{ padding: 8, borderRadius: '4px', fontSize: '0.8rem', width: '100%' }} />",path=path)
        self.assertEqual([x.property for x in found], ["padding","border-radius","font-size"])
        self.assertFalse(self.lines("+ <Media width={640} height={480} />",path=path))
        self.assertFalse(self.lines("+ <div style={{ gap: 'var(--space-8)', width: '100%', margin: 0 }} />",path=path))

    def test_multiline_style_and_css_context(self) -> None:
        path = "apps/web/src/Example.tsx"
        found = self.lines(" <div style={{", "+ padding: 8,", " }} />", path=path)
        self.assertEqual([x.property for x in found], ["padding"])
        self.assertFalse(self.lines(" <div style={{", "+ padding: 'var(--space-8)',", " }} />", path=path))
        self.assertFalse(self.lines("+ const option = { fontSize: 14 };", path=path))
        self.assertEqual([x.property for x in self.lines(" padding:", "+ 8px;")], ["padding"])
        self.assertFalse(self.lines(" padding:", "+ var(--space-8);"))



def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--diff", type=Path, help="unified diff file; stdin by default")
    parser.add_argument("--self-test", action="store_true", help="run deterministic tests")
    parser.add_argument("--allow-empty", action="store_true",
                        help="accept a verified successful diff with no changes (for CI)")
    args = parser.parse_args(argv)
    if args.self_test:
        suite = unittest.defaultTestLoader.loadTestsFromTestCase(GuardTests)
        return 0 if unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful() else 1
    diff = args.diff.read_text(encoding="utf-8") if args.diff else sys.stdin.read()
    if not diff.strip():
        if args.allow_empty:
            print("PASS: verified diff contains no changes to review.")
            return 0
        print("HOLD: empty diff; provide reviewed frontend changes.", file=sys.stderr)
        return 2
    if not HUNK.search(diff) and not any(HUNK.match(x) for x in diff.splitlines()):
        print("HOLD: no unified-diff hunks; provide a text diff.", file=sys.stderr)
        return 2
    findings = scan(diff)
    for f in findings:
        print(f"{f.path}:{f.line}: {f.property}: {f.value}", file=sys.stderr)
    if findings:
        print("HOLD: use design tokens or document a scoped exception.", file=sys.stderr)
        return 1
    print("PASS: no matching new raw lengths in supported diff lines.")
    print("Manual review remains required for token definitions, dynamic/multiline outside supported diff context, exceptions and visual QA.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
