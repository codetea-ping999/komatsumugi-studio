"""constraints.txt pins the tested versions, and every install path uses it.

requirements.txt keeps the allowed ranges for people to read. On its own it
installs whatever is newest on the day, so the same release tarball would get
different packages over time. constraints.txt holds the exact versions that
were tested for the release; these tests keep the two files consistent and
make sure no documented or scripted install drops ``-c constraints.txt``.
"""

from __future__ import annotations

from pathlib import Path
import re
import subprocess
import unittest

from packaging.markers import Marker
from packaging.requirements import Requirement
from packaging.utils import canonicalize_name


REPOSITORY_ROOT = Path(__file__).resolve().parents[1]
REQUIREMENTS = REPOSITORY_ROOT / "requirements.txt"
CONSTRAINTS = REPOSITORY_ROOT / "constraints.txt"

#: Environments the pins are checked against: the tested and recommended one,
#: and the supported Apple Silicon Mac.
LINUX_312 = {
    "python_version": "3.12",
    "python_full_version": "3.12.3",
    "sys_platform": "linux",
    "platform_system": "Linux",
    "platform_machine": "x86_64",
}
MAC_312 = {
    "python_version": "3.12",
    "python_full_version": "3.12.3",
    "sys_platform": "darwin",
    "platform_system": "Darwin",
    "platform_machine": "arm64",
}

#: Packages that exist only for Linux/NVIDIA and must never be required on a Mac.
LINUX_ONLY_PREFIXES = ("nvidia-", "cuda-")
LINUX_ONLY_NAMES = {"triton"}

#: Every place that installs requirements.txt, mapped to the command it must use.
INSTALL_PATHS = {
    "setup.sh": "pip install -r requirements.txt -c constraints.txt",
    "docs/reference.md": "pip install -r requirements.txt -c constraints.txt",
    "docs/setup-guide.md": "pip install -r requirements.txt -c constraints.txt",
    "docs/release/install-from-artifact.md": (
        "./venv/bin/pip install -r requirements.txt -c constraints.txt"
    ),
    "docs/release/validation-window.md": (
        "./venv/bin/pip install -r requirements.txt -c constraints.txt"
    ),
    ".github/workflows/ci.yml": "pip install -r requirements.txt -c constraints.txt",
    "scripts/smoke_release_artifact.py": '"-r", "requirements.txt", "-c", "constraints.txt"',
    "apps/desktop/installer/windows/bootstrap.ps1": "'constraints.txt'",
}


def _requirement_lines(path: Path) -> list[str]:
    lines = []
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.split("#", 1)[0].strip()
        if line:
            lines.append(line)
    return lines


def _constraints() -> list[Requirement]:
    return [Requirement(line) for line in _requirement_lines(CONSTRAINTS)]


def _pins_for(environment: dict[str, str]) -> dict[str, Requirement]:
    pins: dict[str, Requirement] = {}
    for requirement in _constraints():
        if requirement.marker is None or requirement.marker.evaluate(environment):
            pins[canonicalize_name(requirement.name)] = requirement
    return pins


def _pinned_version(requirement: Requirement) -> str:
    (specifier,) = list(requirement.specifier)
    return specifier.version


class ConstraintsFileTests(unittest.TestCase):
    def test_every_line_is_an_exact_pin(self) -> None:
        names = []
        for requirement in _constraints():
            specifiers = list(requirement.specifier)
            self.assertEqual(len(specifiers), 1, str(requirement))
            self.assertEqual(specifiers[0].operator, "==", str(requirement))
            self.assertNotIn("*", specifiers[0].version, str(requirement))
            self.assertFalse(requirement.extras, str(requirement))
            names.append(canonicalize_name(requirement.name))
        self.assertEqual(len(names), len(set(names)), "a package is pinned twice")

    def test_every_direct_requirement_is_pinned_within_its_range(self) -> None:
        # A bumped range in requirements.txt without a refreshed pin would make
        # pip fail to resolve; catch it here instead of at a user's install.
        for environment in (LINUX_312, MAC_312):
            pins = _pins_for(environment)
            for line in _requirement_lines(REQUIREMENTS):
                requirement = Requirement(line)
                if requirement.marker is not None and not requirement.marker.evaluate(environment):
                    continue
                name = canonicalize_name(requirement.name)
                with self.subTest(requirement=line, platform=environment["sys_platform"]):
                    self.assertIn(name, pins, f"{name} has no pin in constraints.txt")
                    self.assertTrue(
                        requirement.specifier.contains(_pinned_version(pins[name]), prereleases=True),
                        f"{pins[name]} is outside {line}",
                    )

    def test_linux_only_packages_carry_a_linux_marker(self) -> None:
        linux_only = [
            requirement
            for requirement in _constraints()
            if canonicalize_name(requirement.name).startswith(LINUX_ONLY_PREFIXES)
            or canonicalize_name(requirement.name) in LINUX_ONLY_NAMES
        ]
        self.assertTrue(linux_only, "expected the NVIDIA CUDA wheels to be pinned")
        for requirement in linux_only:
            with self.subTest(requirement=str(requirement)):
                self.assertIsNotNone(requirement.marker)
                assert requirement.marker is not None
                self.assertFalse(requirement.marker.evaluate(MAC_312))
                self.assertTrue(requirement.marker.evaluate(LINUX_312))

    def test_markers_only_use_platform_and_python_version(self) -> None:
        allowed = re.compile(r'^(sys_platform|python_version|python_full_version)\s*(==|!=|>=)\s*"[^"]+"$')
        for requirement in _constraints():
            if requirement.marker is None:
                continue
            for clause in str(requirement.marker).split(" and "):
                with self.subTest(requirement=str(requirement), clause=clause):
                    self.assertRegex(clause.strip(), allowed)
                    Marker(clause)  # each clause is a valid marker by itself

    def test_tested_python_gets_every_pin(self) -> None:
        # On the tested Python 3.12 nothing is left unpinned by a marker except
        # the Linux-only packages on a Mac.
        linux = _pins_for(LINUX_312)
        self.assertEqual(len(linux), len(_constraints()))
        mac = _pins_for(MAC_312)
        missing_on_mac = set(linux) - set(mac)
        for name in missing_on_mac:
            self.assertTrue(
                name.startswith(LINUX_ONLY_PREFIXES) or name in LINUX_ONLY_NAMES, name
            )


class InstallPathTests(unittest.TestCase):
    def test_every_install_path_uses_the_constraints(self) -> None:
        for relative, expected in INSTALL_PATHS.items():
            with self.subTest(path=relative):
                text = (REPOSITORY_ROOT / relative).read_text(encoding="utf-8")
                self.assertIn(expected, text)

    def test_no_install_path_installs_requirements_without_constraints(self) -> None:
        bare = re.compile(r"pip install -r requirements\.txt(?! -c constraints\.txt)")
        for relative in INSTALL_PATHS:
            text = (REPOSITORY_ROOT / relative).read_text(encoding="utf-8")
            with self.subTest(path=relative):
                self.assertIsNone(bare.search(text), f"{relative} installs without -c constraints.txt")

    def test_release_build_requires_the_constraints_in_the_artifact(self) -> None:
        script = (REPOSITORY_ROOT / "scripts" / "build_release_artifact.sh").read_text(encoding="utf-8")
        self.assertRegex(script, r"for required in [^;\n]*\bconstraints\.txt\b")


class ReleaseArtifactContentTests(unittest.TestCase):
    def test_constraints_is_tracked_and_not_export_ignored(self) -> None:
        # The artifact is cut with `git archive HEAD`, which honours
        # export-ignore; an untracked or export-ignored file never ships.
        try:
            tracked = subprocess.run(
                ["git", "-C", str(REPOSITORY_ROOT), "ls-files", "--error-unmatch", "constraints.txt"],
                capture_output=True,
                text=True,
                check=False,
            )
            attributes = subprocess.run(
                ["git", "-C", str(REPOSITORY_ROOT), "check-attr", "export-ignore", "--", "constraints.txt"],
                capture_output=True,
                text=True,
                check=False,
            )
        except FileNotFoundError:
            self.skipTest("git is not available")
        if attributes.returncode != 0:
            self.skipTest("not inside a git checkout")
        self.assertEqual(tracked.returncode, 0, "constraints.txt must be committed")
        self.assertTrue(
            attributes.stdout.strip().endswith("export-ignore: unspecified"),
            attributes.stdout,
        )
