"""The area feed's pure pieces (contract: docs/superpowers/specs/2026-12-23-redesign-backend-contract.md, section 1).

Trip names, the simplified card line and profile, misses in plain words, the feed's request, and how trips are placed
on pages. Nothing here searches or scores; the engine's `plan_trip` does that, one start at a time.
"""

import re

KIND_WORDS = {"loop": "loop", "lollipop": "lollipop", "out_and_back": "out and back", "one_way": "one way"}
_TRAIL_WORD = re.compile(r"\s*\bTrail\b\s*", re.IGNORECASE)


def _short(name: str) -> str:
    """A trail's name without the word "Trail": "Red Creek Trail" -> "Red Creek"."""
    return re.sub(r"\s+", " ", _TRAIL_WORD.sub(" ", name)).strip() or name.strip()


def trip_name(kind: str, edges: list[dict], start_name: str | None, destination_name: str | None) -> str:
    """The contract's naming rule: the destination; else the two longest named trails that aren't roads (lengths of
    the same trail added); else "Loop from <start>", or "Unnamed loop" when the start has no name."""
    word = KIND_WORDS.get(kind, kind.replace("_", " "))
    if destination_name:
        return f"{destination_name} {word}"
    lengths: dict[str, float] = {}
    for d in edges:
        if d.get("is_road") or not (d.get("name") or "").strip():
            continue
        short = _short(d["name"])
        lengths[short] = lengths.get(short, 0.0) + float(d.get("length_m") or 0.0)
    named = sorted(lengths, key=lambda n: (-lengths[n], n))[:2]
    if named:
        return f"{' and '.join(named)} {word}"
    if start_name:
        return f"{word[0].upper()}{word[1:]} from {start_name}"
    return f"Unnamed {word}"
