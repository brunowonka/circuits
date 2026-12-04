#!/usr/bin/env python3
"""Validates low-fidelity SVG and Markdown wireframes under docs/wireframes/."""

from __future__ import annotations

import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parents[4]
WIREFRAMES_DIR = ROOT_DIR / "docs" / "wireframes"

EXPECTED_UI_IDS = {
    # UI Chrome
    "REQ-UI-001",
    "REQ-UI-002",
    "REQ-UI-003",
    "REQ-UI-004",
    # Editing & Wiring
    "REQ-EDIT-001",
    "REQ-EDIT-002",
    "REQ-EDIT-003",
    "REQ-EDIT-004",
    "REQ-EDIT-005",
    "REQ-EDIT-006",
    "REQ-EDIT-007",
    "REQ-EDIT-008",
    "REQ-EDIT-009",
    # Rendering & Visual Feedback
    "REQ-REND-001",
    "REQ-REND-002",
    "REQ-REND-003",
    "REQ-REND-006",
    # Persistence
    "REQ-STOR-001",
    "REQ-STOR-002",
    "REQ-STOR-003",
    "REQ-STOR-009",
    "REQ-STOR-010",
    # Netlist & Subcircuits UX
    "REQ-NET-002",
    "REQ-NET-004",
    "REQ-NET-006",
    "REQ-NET-007",
    # Simulation Transport
    "REQ-SIM-009",
    "REQ-SIM-010",
    # Component Common & Primitives
    "REQ-COMP-004",
    "COMP-001",
    "COMP-002",
    "COMP-003",
    "COMP-004",
    "COMP-005",
    "COMP-006",
    "COMP-007",
    "COMP-008",
    "COMP-009",
    "COMP-010",
    "COMP-011",
    "COMP-012",
    "COMP-013",
    "COMP-014",
    "COMP-015",
    "COMP-016",
    "COMP-017",
    "COMP-018",
    "COMP-019",
    "COMP-020",
    "COMP-021",
}

MD_LINK_RE = re.compile(r"!?\[[^\]]*\]\(([^)]+)\)")
SPEC_ID_RE = re.compile(
    r"\b(?:REQ-[A-Z]+-[0-9]{3}|ARCH-[0-9]{3}|IPC-[0-9]{3}|COMP-[0-9]{3})\b"
)
EXTERNAL_URL_RE = re.compile(r"https?://(?!www\.w3\.org/)", re.IGNORECASE)


def strip_ns(tag: str) -> str:
    return tag.split("}", 1)[-1] if "}" in tag else tag


def main() -> int:
    failures: list[str] = []

    if not WIREFRAMES_DIR.is_dir():
        print(f"[FAIL] Missing directory: {WIREFRAMES_DIR}", file=sys.stderr)
        return 1

    readme_path = WIREFRAMES_DIR / "README.md"
    if not readme_path.is_file():
        failures.append("Missing docs/wireframes/README.md index document")

    md_files = sorted(WIREFRAMES_DIR.glob("*.md"))
    svg_files = sorted(WIREFRAMES_DIR.rglob("*.svg"))

    if len(md_files) < 2:
        failures.append("Expected README.md plus at least one wireframe spec .md file")
    if not svg_files:
        failures.append("No .svg artboards found under docs/wireframes/")

    # 1. Validate SVG XML structure, attributes, and offline safety
    for svg_path in svg_files:
        rel = svg_path.relative_to(ROOT_DIR)
        raw_text = svg_path.read_text(encoding="utf-8")

        if EXTERNAL_URL_RE.search(raw_text):
            failures.append(f"{rel}: Contains forbidden external http(s) URL")

        try:
            tree = ET.parse(svg_path)
        except ET.ParseError as exc:
            failures.append(f"{rel}: Malformed XML ({exc})")
            continue

        root = tree.getroot()
        if strip_ns(root.tag) != "svg":
            failures.append(f"{rel}: Root element must be <svg>, got <{root.tag}>")

        for attr in ("viewBox", "width", "height"):
            if not root.attrib.get(attr):
                failures.append(f"{rel}: Missing required <svg {attr}=...> attribute")

        for elem in root.iter():
            if strip_ns(elem.tag).lower() == "script":
                failures.append(f"{rel}: Forbidden <script> element in static wireframe SVG")

    # 2. Validate Markdown links, embedded SVGs, and requirement ID coverage
    referenced_svgs: set[Path] = set()
    covered_ids: set[str] = set()

    for md_path in md_files:
        rel_md = md_path.relative_to(ROOT_DIR)
        text = md_path.read_text(encoding="utf-8")
        covered_ids.update(SPEC_ID_RE.findall(text))

        for match in MD_LINK_RE.finditer(text):
            target_raw = match.group(1).strip()
            if (
                not target_raw
                or target_raw.startswith("#")
                or target_raw.startswith(("http://", "https://", "mailto:", "conversation://"))
            ):
                continue

            if target_raw.startswith("file://"):
                failures.append(
                    f"{rel_md}: Use portable relative paths inside docs/wireframes/ instead of file:// ({target_raw})"
                )
                continue

            path_part = target_raw.split("#", 1)[0]
            resolved = (md_path.parent / path_part).resolve()
            if not resolved.exists():
                failures.append(f"{rel_md}: Broken relative link -> {target_raw}")
            elif resolved.suffix.lower() == ".svg":
                referenced_svgs.add(resolved)

    for svg_path in svg_files:
        if svg_path.resolve() not in referenced_svgs:
            failures.append(
                f"{svg_path.relative_to(ROOT_DIR)}: Orphaned SVG not referenced by any docs/wireframes/*.md"
            )

    missing_ids = sorted(EXPECTED_UI_IDS - covered_ids)
    if missing_ids:
        failures.append(
            "Missing wireframe coverage for expected UI/Component IDs: "
            + ", ".join(missing_ids)
        )

    print("=== Designer Wireframe Validation ===")
    print(f"  Markdown specs : {len(md_files)}")
    print(f"  SVG artboards  : {len(svg_files)}")
    print(f"  Referenced IDs : {len(covered_ids)} total ({len(EXPECTED_UI_IDS - set(missing_ids))}/{len(EXPECTED_UI_IDS)} core UI/COMP IDs)")

    if failures:
        print("\n[FAIL] Validation errors detected:", file=sys.stderr)
        for item in failures:
            print(f"  - {item}", file=sys.stderr)
        return 1

    print("  Result         : PASS (all SVGs well-formed, links resolved, 100% core UI/COMP coverage)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
