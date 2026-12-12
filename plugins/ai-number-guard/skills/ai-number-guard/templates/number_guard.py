"""AI number guard: an AI model may only state numbers that are in the data it was given.

Every figure in its reply that cannot be found there is returned as ``unverified``, so the app
can flag it to the reader instead of presenting it as fact. Pure, standard library only.

    result = verify_numbers(reply_text, facts_sent_to_the_model)
    result.unverified  # e.g. ["5,200"]

Same rules as numberGuard.ts: rounded to the precision stated, 4.7k-style abbreviations,
percent matches a fraction (12% <-> 0.12), sign ignored, derived figures stay unverified.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any, Iterable

__all__ = ["Claimed", "VerifyResult", "extract_numbers", "fact_numbers", "verify_numbers", "mark_unverified"]

_SUFFIX = {"k": 1e3, "m": 1e6, "mn": 1e6, "b": 1e9, "bn": 1e9}

_NOT_CLAIMS = [
    (re.compile(r"\b\d{4}-\d{2}-\d{2}(?:[T ][\d:.]+Z?)?\b"), 0),          # ISO dates and timestamps
    (re.compile(r"\b\d{1,2}/\d{1,2}/\d{2,4}\b"), 0),                      # 12/31/2026
    (re.compile(r"\b\d{1,2}:\d{2}(?::\d{2})?\s?(?:am|pm)?\b", re.I), 0),  # clock times
    (re.compile(r"\b(?:19|20)\d{2}\b(?![.,]\d|\s?%)"), 0),                # years
    (re.compile(r"\bv?\d+\.\d+\.\d+\b"), 0),                              # versions
    (re.compile(r"^\s*\d{1,2}[.)]\s+", re.M), 0),                         # list markers
    (re.compile(r"\b(?:Q[1-4]|H[12])\b"), 0),                             # quarters, halves
]
_NUMBER = re.compile(r"(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\s?(bn|mn|[kKmMbB])?(?![A-Za-z])(\s?%)?")


@dataclass(frozen=True)
class Claimed:
    raw: str
    value: float
    decimals: int
    percent: bool
    sig_figs: int | None


@dataclass
class VerifyResult:
    checked: int
    unverified: list[str] = field(default_factory=list)


def extract_numbers(text: str) -> list[Claimed]:
    """Numbers a reader would take as claims (not dates, years, times, list markers or versions)."""
    cleaned = text
    for pattern, _ in _NOT_CLAIMS:
        cleaned = pattern.sub(" ", cleaned)
    out: list[Claimed] = []
    for m in _NUMBER.finditer(cleaned):
        int_part = m.group(1).replace(",", "")
        dec = m.group(2) or ""
        suffix = (m.group(3) or "").lower()
        value = float(f"{int_part}.{dec}" if dec else int_part)
        if suffix:
            value *= _SUFFIX[suffix]
        if not math.isfinite(value):
            continue
        digits = len(int_part.lstrip("0") + dec) or 1
        out.append(Claimed(m.group(0).strip(), value, 0 if suffix else len(dec), bool(m.group(4)), digits if suffix else None))
    return out


def fact_numbers(facts: Any) -> list[float]:
    """Every number anywhere in a JSON-like value, including numbers written inside strings."""
    out: list[float] = []
    seen: set[int] = set()

    def walk(v: Any) -> None:
        if isinstance(v, bool):
            return
        if isinstance(v, (int, float)):
            if math.isfinite(v):
                out.append(float(v))
        elif isinstance(v, str):
            out.extend(c.value for c in extract_numbers(v))
        elif isinstance(v, dict):
            if id(v) in seen:
                return
            seen.add(id(v))
            for x in v.values():
                walk(x)
        elif isinstance(v, (list, tuple, set)):
            if id(v) in seen:
                return
            seen.add(id(v))
            for x in v:
                walk(x)

    walk(facts)
    return out


def _round_to(x: float, decimals: int) -> float:
    p = 10 ** decimals
    return math.floor(x * p + 0.5) / p  # half away from zero for positives, like JS Math.round


def _round_sig(x: float, sig: int) -> float:
    return 0.0 if x == 0 else float(f"{x:.{sig}g}")


def _matches(c: Claimed, fact: float, fraction_percent: bool) -> bool:
    candidates = [abs(fact)]
    if c.percent and fraction_percent and abs(fact) <= 1:
        candidates.append(abs(fact) * 100)
    return any(
        abs(f - c.value) < 1e-9
        or _round_to(f, c.decimals) == c.value
        or (c.sig_figs is not None and _round_sig(f, c.sig_figs) == c.value)
        for f in candidates
    )


def verify_numbers(text: str, facts: Any, *, fraction_percent: bool = True, allow: Iterable[float] = ()) -> VerifyResult:
    """Figures in ``text`` that are not present (to the precision stated) in ``facts``."""
    known = fact_numbers(facts) + [float(a) for a in allow]
    claims = extract_numbers(text)
    unverified: list[str] = []
    for c in claims:
        if not any(_matches(c, f, fraction_percent) for f in known) and c.raw not in unverified:
            unverified.append(c.raw)
    return VerifyResult(checked=len(claims), unverified=unverified)


def mark_unverified(text: str, unverified: list[str]) -> list[tuple[str, bool]]:
    """The text split into (part, is_unverified) for highlighting."""
    if not unverified:
        return [(text, False)]
    alternatives = "|".join(re.escape(u) for u in sorted(unverified, key=len, reverse=True))
    pattern = re.compile(rf"(?<![\d.,])({alternatives})(?!\d)")
    out: list[tuple[str, bool]] = []
    last = 0
    for m in pattern.finditer(text):
        if m.start() > last:
            out.append((text[last:m.start()], False))
        out.append((m.group(0), True))
        last = m.end()
    if last < len(text):
        out.append((text[last:], False))
    return out
