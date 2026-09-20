#!/usr/bin/env python3
"""
t-775 — locate a mutation anchor, and SAY WHERE IT LANDED.

Mutation testing is only evidence if the mutation changed what you believe it
changed. Three separate near-misses in one day came from trusting the scaffold:

  - t-768: a restore step failed, so later mutants ran against a dirty tree;
  - t-769: a mutation silently did not apply, and read as a survivor;
  - t-771: Kelly's first mutant anchored on `revoked: boolean;` — the INTERFACE
    DECLARATION rather than the `return` it meant — so it changed no behaviour and
    reported 34/34. A false survivor on a security fail-open.

Counting occurrences catches the first two shapes: zero matches, or an ambiguous
anchor. It cannot catch the third, because that anchor DID appear exactly once — in
the wrong place. Nothing about "one match" says the match is the site you meant.

So this does two things a bare `str.replace` does not:

  1. It reports the match as `path:line` with surrounding context, so a run is
     readable as "it mutated THIS", not merely "it applied". (`path` is filled by the
     CLI, which is the layer that knows the file; `locate()` takes text, not a path.)
  2. It lets a mutant declare where it expects to land (`expect`), and refuses when
     the match is somewhere else. That turns an intention kept in the author's head
     into something the tool can check.

This tool only LOCATES. It never edits a file and never applies a replacement, so a
refusal is only worth anything if the caller actually stops on it — a script that
ignores the exit code keeps exactly the blind spot this was written for.

Used as a library (`locate`) or as a CLI that prints one JSON object.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import dataclass, asdict


@dataclass
class Located:
    ok: bool
    reason: str
    count: int
    path: str = ""
    line: int | None = None
    matched_line: str = ""
    context: str = ""


def locate(text: str, anchor: str, expect: str | None = None, context_lines: int = 2) -> Located:
    """Find `anchor` in `text`, exactly once, optionally where `expect` says.

    `expect` is a regex matched against the line the anchor starts on, so a mutant
    can say "this belongs on a `return`" and be refused when it lands on a type.
    """
    count = text.count(anchor)
    if count == 0:
        return Located(ok=False, reason="the anchor does not appear: nothing would be mutated", count=0)
    if count > 1:
        return Located(ok=False, reason=f"the anchor appears {count} times, so the site is ambiguous", count=count)

    at = text.index(anchor)
    line_no = text.count("\n", 0, at) + 1
    lines = text.splitlines()
    matched = lines[line_no - 1] if line_no - 1 < len(lines) else ""

    lo = max(0, line_no - 1 - context_lines)
    hi = min(len(lines), line_no + context_lines)
    context = "\n".join(
        f"{'>' if i == line_no - 1 else ' '} {i + 1:5d} | {lines[i]}" for i in range(lo, hi)
    )

    if expect is not None and not re.search(expect, matched):
        return Located(
            ok=False,
            reason=(f"the anchor landed on line {line_no}, which does not match the expected site "
                    f"/{expect}/ — mutating here would prove nothing about the site you meant"),
            count=1, line=line_no, matched_line=matched, context=context,
        )

    return Located(ok=True, reason="anchor located", count=1, line=line_no, matched_line=matched, context=context)


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description="Locate a mutation anchor and report where it landed.")
    ap.add_argument("--file", required=True)
    ap.add_argument("--anchor", required=True)
    ap.add_argument("--expect", default=None, help="regex the anchor's own line must match")
    ap.add_argument("--context-lines", type=int, default=2)
    args = ap.parse_args(argv)

    with open(args.file, encoding="utf-8") as fh:
        found = locate(fh.read(), args.anchor, args.expect, args.context_lines)
    found.path = args.file

    print(json.dumps(asdict(found), ensure_ascii=False))
    # A located anchor exits 0; anything else is a refusal the caller must not ignore.
    return 0 if found.ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
