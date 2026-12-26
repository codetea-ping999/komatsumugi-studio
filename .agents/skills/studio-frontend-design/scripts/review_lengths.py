"""Review changed CSS/inline-style literal lengths (bounded diff context, not a full parser)."""
from __future__ import annotations

import argparse
from collections import Counter
from dataclasses import dataclass, replace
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
    r"(?P<value>\"[^\"\n]*\"|'[^'\n]*'|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?![\w.]))(?=\s*(?:,|$))"
)
CAMEL = re.compile(r"[A-Z]")
EXCEPTION = re.compile(r"/\*\s*design-token-exception:\s*([^*\n]+?)\s*\*/")
COMMENT = re.compile(r"/\*.*?\*/")
HUNK = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$")


@dataclass(frozen=True)
class Finding:
    path: str
    line: int
    property: str
    value: str
    changed: bool = True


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


class DiffFormatError(ValueError):
    """The supplied input is incomplete or not a supported Git text diff."""


def git_path(value: str, prefix: str | None = None) -> str:
    """Decode Git core.quotePath C-style quotes, including UTF-8 octal escapes.

    The ---/+++ path or rename metadata is authoritative. Unquoted paths may
    contain spaces; a Git file header can include a trailing tab.
    """
    if value.startswith('"'):
        quoted = re.fullmatch(r'"((?:[^"\\]|\\.)*)"\t?', value)
        if quoted is None:
            raise DiffFormatError("unterminated quoted path")
        data = bytearray()
        body = quoted[1]
        while body:
            if body[0] != "\\":
                data.extend(body[0].encode("utf-8", "surrogateescape"))
                body = body[1:]
                continue
            octal = re.match(r"\\([0-3][0-7]{2})", body)
            if octal:
                data.append(int(octal[1], 8))
                body = body[4:]
                continue
            escapes = {"a": 7, "b": 8, "t": 9, "n": 10, "v": 11, "f": 12,
                       "r": 13, '"': 34, "\\": 92}
            if len(body) < 2 or body[1] not in escapes:
                raise DiffFormatError("invalid quoted path escape")
            data.append(escapes[body[1]])
            body = body[2:]
        path = data.decode("utf-8", "surrogateescape")
    else:
        path = value.removesuffix("\t")
    if path == "/dev/null" and prefix is not None:
        return path
    if not path or "\0" in path:
        raise DiffFormatError("empty or invalid file path")
    if prefix is not None:
        if not path.startswith(prefix) or len(path) == len(prefix):
            raise DiffFormatError(f"expected {prefix} path")
        return path[len(prefix):]
    return path


def check_git_header(source: str) -> None:
    """Validate that a diff --git record names two paths.

    Unquoted filenames can contain spaces. The file's paired ---/+++ headers
    (or rename metadata) supply the exact paths used by the guard.
    """
    value = source.removeprefix("diff --git ")
    if value.startswith('"'):
        first = re.match(r'"(?:[^"\\]|\\.)*" ', value)
        if not first:
            raise DiffFormatError("invalid quoted diff header")
        git_path(first[0][:-1], "a/")
        git_path(value[first.end():], "b/")
    else:
        # Git quotes the destination separately when needed.
        parts = list(re.finditer(r' (?=b/|"b/)', value))
        if not parts:
            raise DiffFormatError("diff header is missing destination path")
        sep = parts[-1].start()
        git_path(value[:sep], "a/")
        git_path(value[sep+1:], "b/")


@dataclass(frozen=True)
class DiffLine:
    number: int
    text: str
    changed: bool


@dataclass(frozen=True)
class DiffHunk:
    old_path: str
    new_path: str
    old: list[DiffLine]
    new: list[DiffLine]


def parse_diff(diff: str) -> list[DiffHunk]:
    """Strictly read Git's ordinary --no-textconv --unified diff.

    Metadata-only mode/rename/copy/empty-file and non-text Binary files
    records are valid and intentionally do not produce text findings.
    Reject unknown/truncated records instead of returning a false clean result.
    """
    hunks: list[DiffHunk] = []
    lines = diff.splitlines()
    i = 0
    saw_record = False
    while i < len(lines):
        if not lines[i].startswith("diff --git "):
            raise DiffFormatError(f"expected diff --git at line {i+1}")
        check_git_header(lines[i])
        i += 1
        saw_record = True
        metadata: set[str] = set()
        old_path: str | None = None
        new_path: str | None = None
        file_hunks = 0
        while i < len(lines) and not lines[i].startswith("diff --git "):
            source = lines[i]
            if source.startswith("--- "):
                if old_path is not None or new_path is not None or file_hunks:
                    raise DiffFormatError("duplicate/out-of-order old file header")
                old_path = git_path(source[4:], "a/")
                i += 1
                continue
            if source.startswith("+++ "):
                if old_path is None or new_path is not None or file_hunks:
                    raise DiffFormatError("missing/duplicate/out-of-order file header")
                new_path = git_path(source[4:], "b/")
                if old_path == new_path == "/dev/null":
                    raise DiffFormatError("both sides are /dev/null")
                i += 1
                continue
            match = HUNK.match(source)
            if match:
                if old_path is None or new_path is None:
                    raise DiffFormatError("hunk without paired file headers")
                old_line, new_line = int(match[1]), int(match[3])
                old_remaining = int(match[2]) if match[2] is not None else 1
                new_remaining = int(match[4]) if match[4] is not None else 1
                if old_remaining + new_remaining == 0:
                    raise DiffFormatError("empty hunk")
                if (old_path == "/dev/null" and old_remaining or
                        new_path == "/dev/null" and new_remaining):
                    raise DiffFormatError("hunk lines on /dev/null side")
                old: list[DiffLine] = []
                new: list[DiffLine] = []
                changed = False
                last_was_data = False
                i += 1
                while old_remaining or new_remaining:
                    if i >= len(lines):
                        raise DiffFormatError("truncated hunk")
                    line = lines[i]
                    if line == "\\ No newline at end of file":
                        if not last_was_data:
                            raise DiffFormatError("orphan newline marker")
                        last_was_data = False
                        i += 1
                        continue
                    kind = line[:1]
                    if kind not in ("+", "-", " "):
                        raise DiffFormatError(f"invalid/truncated hunk at line {i+1}")
                    if kind in (" ", "-"):
                        if old_remaining <= 0:
                            raise DiffFormatError("old line count exceeded")
                        old.append(DiffLine(old_line, line[1:], kind == "-"))
                        old_line += 1
                        old_remaining -= 1
                    if kind in (" ", "+"):
                        if new_remaining <= 0:
                            raise DiffFormatError("new line count exceeded")
                        new.append(DiffLine(new_line, line[1:], kind == "+"))
                        new_line += 1
                        new_remaining -= 1
                    changed |= kind != " "
                    last_was_data = True
                    i += 1
                if not changed:
                    raise DiffFormatError("hunk has no change")
                if i < len(lines) and lines[i] == "\\ No newline at end of file":
                    i += 1
                hunks.append(DiffHunk(old_path, new_path, old, new))
                file_hunks += 1
                continue
            # Ordinary Git metadata precedes file headers. Binary markers do
            # not provide text hunks and cannot be inspected by this guard.
            if old_path is not None or new_path is not None or file_hunks:
                raise DiffFormatError(f"unexpected text after file header/hunk at line {i+1}")
            mode = re.fullmatch(r"(old mode|new mode|new file mode|deleted file mode) [0-7]{6}", source)
            change = re.fullmatch(r"(rename from|rename to|copy from|copy to) (.+)", source)
            if mode:
                metadata.add(mode[1])
            elif change:
                git_path(change[2])
                metadata.add(change[1])
            elif re.fullmatch(r"(?:dis)?similarity index (?:100|[0-9]{1,2})%", source):
                metadata.add("similarity")
            elif re.fullmatch(r"index [0-9a-f]+\.\.[0-9a-f]+(?: [0-7]{6})?", source):
                metadata.add("index")
            elif re.fullmatch(r"Binary files .+ and .+ differ", source):
                metadata.add("binary")
            else:
                raise DiffFormatError(f"unsupported or malformed diff metadata at line {i+1}")
            i += 1
        for first, second in (("old mode", "new mode"), ("rename from", "rename to"),
                              ("copy from", "copy to")):
            if (first in metadata) != (second in metadata):
                raise DiffFormatError(f"incomplete {first}/{second} metadata")
        if file_hunks == 0:
            if old_path is not None or new_path is not None:
                raise DiffFormatError("file headers without a complete hunk")
            supported = (
                "binary" in metadata or "rename from" in metadata or
                "copy from" in metadata or "old mode" in metadata or
                (("new file mode" in metadata or "deleted file mode" in metadata)
                 and "index" in metadata)
            )
            if not supported:
                raise DiffFormatError("record has no text hunks or valid metadata-only change")
    if not saw_record:
        raise DiffFormatError("no Git diff records")
    return hunks


def side_findings(path: str, lines: list[DiffLine]) -> list[Finding]:
    """Find supported declarations on one side, including diff context."""
    if not relevant(path):
        return []
    result: list[Finding] = []
    inline_style = False
    pending_css = ""
    pending_line = 0
    pending_changed = False
    for line in lines:
        content = line.text
        if path.endswith(".css"):
            if pending_css:
                joined = pending_css + " " + content
                result.extend(replace(f, changed=pending_changed or line.changed)
                              for f in review_line(path, pending_line, joined))
            else:
                result.extend(replace(f, changed=line.changed)
                              for f in review_line(path, line.number, content))
            if re.fullmatch(rf"\s*(?:{PROPERTIES})\s*:\s*", content):
                pending_css = content.strip()
                pending_line = line.number
                pending_changed = line.changed
            else:
                pending_css = ""
        else:
            start = re.search(r"\bstyle\s*=\s*\{\s*\{", content)
            if start:
                inline_style = True
                content = content[start.end():]
            if inline_style:
                close = re.search(r"\}\s*\}", content)
                result.extend(replace(f, changed=line.changed)
                              for f in review_line(path, line.number,
                                                   content[:close.start()] if close else content,
                                                   inline_style=True))
                if close:
                    inline_style = False
    return result


def declaration_key(finding: Finding) -> tuple[str, str]:
    """Canonicalize spelling-only changes without interpreting CSS/TS values."""
    value = finding.value.strip()
    if len(value) >= 2 and value[0] in ("'", '"') and value[-1] == value[0]:
        value = value[1:-1]
    return finding.property, " ".join(value.split())


def scan(diff: str) -> list[Finding]:
    """Report newly introduced supported occurrences, not all touched lines.

    Old/new sides include the same hunk context. A count per declaration
    key grandfathers existing literals even on a rewritten line, and reports
    extra occurrences. This is bounded diff review, not full selector or TS
    analysis; moving identically valued declarations within one hunk and
    dynamic expressions require manual review.
    """
    findings: list[Finding] = []
    for hunk in parse_diff(diff):
        if not relevant(hunk.new_path):
            continue
        # A moved/renamed relevant source is already subject to the contract;
        # a rename from an unrelated location is a new supported declaration.
        old_counts = Counter(declaration_key(f) for f in side_findings(hunk.old_path, hunk.old))
        new_findings = side_findings(hunk.new_path, hunk.new)
        # Match unchanged context first so a duplicate new occurrence is
        # reported at its actual changed line, not a later context line.
        for f in sorted(new_findings, key=lambda item: item.changed):
            key = declaration_key(f)
            if old_counts[key]:
                old_counts[key] -= 1
            else:
                findings.append(f)
    return sorted(findings, key=lambda item: (item.path, item.line))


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

    def test_grandfather_existing_literal_on_rewritten_line(self) -> None:
        self.assertFalse(self.lines("- .x { padding: 7px; color: red; }",
                                    "+ .x { padding: 7px; color: blue; }"))
        self.assertEqual([f.value for f in self.lines(
            "- .x { padding: 7px; color: red; }", "+ .x { padding: 8px; color: red; }"
        )], ["8px"])
        self.assertEqual([f.value for f in self.lines(
            "+ .new { padding: 7px; }", " .legacy { padding: 7px; }"
        )], ["7px"])
        self.assertEqual(self.lines("+ .new { padding: 7px; }",
                                    " .legacy { padding: 7px; }")[0].line, 7)
        path = "apps/web/src/A.tsx"
        self.assertFalse(self.lines('- <div className="old" style={{padding: 7}} />',
                                    '+ <div className="new" style={{padding: 7}} />', path=path))
        self.assertEqual([f.value for f in self.lines(
            '- <div style={{padding: 7}} />', '+ <div style={{padding: 8}} />', path=path
        )], ["8"])

    def test_dynamic_inline_expression_is_manual(self) -> None:
        path = "apps/web/src/A.tsx"
        self.assertFalse(self.lines("+ <div style={{ width: 1 / columns }} />", path=path))
        self.assertFalse(self.lines("+ <div style={{ padding: '8px' + unit }} />", path=path))
        self.assertTrue(self.lines("+ <div style={{ width: 8 }} />", path=path))

    def test_split_property_with_unchanged_value_context(self) -> None:
        hits = self.lines("- other:", "+ padding:", "  8px;")
        self.assertEqual([(f.property, f.value, f.line) for f in hits], [("padding", "8px", 7)])
        self.assertFalse(self.lines(" padding:", "  8px;", "- color: red;", "+ color: blue;"))

    def test_valid_metadata_only(self) -> None:
        prefix = "diff --git a/apps/web/src/a.css b/apps/web/src/a.css\n"
        self.assertFalse(scan(prefix + "old mode 100644\nnew mode 100755\n"))
        self.assertFalse(scan("diff --git a/apps/web/src/a.css b/apps/web/src/b.css\n"
                              "similarity index 100%\nrename from apps/web/src/a.css\n"
                              "rename to apps/web/src/b.css\n"))
        self.assertFalse(scan("diff --git a/apps/web/src/a.png b/apps/web/src/a.png\n"
                              "index 1234567..7654321 100644\n"
                              "Binary files a/apps/web/src/a.png and b/apps/web/src/a.png differ\n"))
        self.assertFalse(scan(prefix + "new file mode 100644\nindex 0000000..e69de29\n"))
        self.assertFalse(scan(prefix + "deleted file mode 100644\nindex e69de29..0000000\n"))

    def test_malformed_or_truncated_diff(self) -> None:
        prefix = ("diff --git a/apps/web/src/a.css b/apps/web/src/a.css\n"
                  "--- a/apps/web/src/a.css\n+++ b/apps/web/src/a.css\n")
        for malformed in ("@@ -1 +1 @@\n-a\n+b\n",
                          prefix + "@@ -1,10 +1,10 @@\n-a\n+b\n",
                          prefix + "@@ -1 +1 @@\n-a\n+b\n+extra\n",
                          prefix,
                          "diff --git a/apps/web/src/a.css b/apps/web/src/a.css\nold mode 100644\n"):
            with self.subTest(malformed=malformed):
                with self.assertRaises(DiffFormatError):
                    scan(malformed)

    def test_quoted_unicode_paths_and_spaces(self) -> None:
        quoted = (r'diff --git "a/apps/web/src/\346\227\245.css" "b/apps/web/src/\346\227\245.css"' + "\n"
                  + r'--- "a/apps/web/src/\346\227\245.css"' + "\n"
                  + r'+++ "b/apps/web/src/\346\227\245.css"' + "\n"
                  + "@@ -1 +1 @@\n-.x{padding:7px;}\n+.x{padding:8px;}\n")
        hits = scan(quoted)
        self.assertEqual([(f.path, f.value) for f in hits], [("apps/web/src/日.css", "8px")])
        self.assertEqual(self.lines("+ padding: 8px;", path="apps/web/src/a b.css")[0].path,
                         "apps/web/src/a b.css")

    def test_no_newline_markers_and_multiple_records(self) -> None:
        patch = ("diff --git a/apps/web/src/a.css b/apps/web/src/a.css\n"
                 "--- a/apps/web/src/a.css\n+++ b/apps/web/src/a.css\n"
                 "@@ -1 +1 @@\n-.x{padding:7px;}\n\\ No newline at end of file\n"
                 "+.x{padding:8px;}\n\\ No newline at end of file\n")
        mode = ("diff --git a/apps/web/src/b.css b/apps/web/src/b.css\n"
                "old mode 100644\nnew mode 100755\n")
        self.assertEqual([f.value for f in scan(mode+patch)], ["8px"])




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
    try:
        diff = args.diff.read_text(encoding="utf-8", errors="surrogateescape") if args.diff else sys.stdin.read()
    except (OSError, UnicodeError) as error:
        print(f"HOLD: unreadable diff: {error}", file=sys.stderr)
        return 2
    if not diff.strip():
        if args.allow_empty:
            print("PASS: verified diff contains no changes to review.")
            return 0
        print("HOLD: empty diff; provide reviewed frontend changes.", file=sys.stderr)
        return 2
    try:
        findings = scan(diff)
    except DiffFormatError as error:
        print(f"HOLD: invalid/incomplete Git diff: {error}", file=sys.stderr)
        return 2
    for f in findings:
        print(f"{f.path}:{f.line}: {f.property}: {f.value}", file=sys.stderr)
    if findings:
        print("HOLD: use design tokens or document a scoped exception.", file=sys.stderr)
        return 1
    print("PASS: no matching new raw length occurrences in supported diff hunks.")
    print("Manual review remains required for moved declarations, metadata-only/binary files, token definitions, dynamic values, exceptions and visual QA.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
