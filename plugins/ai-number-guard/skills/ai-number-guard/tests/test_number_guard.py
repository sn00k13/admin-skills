"""Run: python -m unittest discover -s plugins/ai-number-guard/skills/ai-number-guard/tests"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "templates"))
from number_guard import extract_numbers, fact_numbers, mark_unverified, verify_numbers  # noqa: E402

FACTS = {
    "period": {"from": "2026-11-01", "to": "2026-11-30"},
    "followers": 4700, "growthPct": 4.25, "reach": 1650, "churnRate": 0.12, "change": -5, "revenue": 1234567,
    "accounts": [{"name": "IG", "followers": 4700}], "note": "Net growth was 230 followers",
}


def unverified(text, facts=FACTS):
    return verify_numbers(text, facts).unverified


class Accepts(unittest.TestCase):
    def test_however_written(self):
        self.assertEqual(unverified("Followers reached 4,700, up 4.25% (230 gained). Reach was 1,650."), [])
        self.assertEqual(unverified("₦30,000 spent", {"spend": 30000}), [])

    def test_rounded_to_precision_stated(self):
        self.assertEqual(unverified("About 4.3% growth"), [])
        self.assertEqual(unverified("Roughly 4.7k followers"), [])
        self.assertEqual(unverified("Revenue was $1.2M"), [])
        self.assertEqual(unverified("Revenue was about 1.23m"), [])

    def test_percent_fraction_and_sign(self):
        self.assertEqual(unverified("Churn was 12%"), [])
        self.assertEqual(unverified("Visits fell 5% this month"), [])


class Flags(unittest.TestCase):
    def test_made_up(self):
        self.assertEqual(unverified("Followers hit 5,200 and reach was 1,650."), ["5,200"])
        self.assertEqual(unverified("Growth was 9.9%"), ["9.9%"])
        self.assertEqual(unverified("Revenue was $2M"), ["2M"])

    def test_derived(self):
        self.assertEqual(unverified("That is 470 more than before"), ["470"])

    def test_percent_vs_whole_number(self):
        self.assertEqual(unverified("Up 12% on last month", {"visits": 12000}), ["12%"])

    def test_dedupe_and_count(self):
        r = verify_numbers("999 then 999 then 4,700", FACTS)
        self.assertEqual((r.checked, r.unverified), (3, ["999"]))


class NotClaims(unittest.TestCase):
    def test_dates_years_times_lists_versions(self):
        r = verify_numbers("1. In 2026, between 2026-11-01 and 11/30/2026 at 10:30 am (Q4, v1.4.0), followers were 4,700.\n2) Next", FACTS)
        self.assertEqual((r.checked, r.unverified), (1, []))

    def test_allow_list_and_bools(self):
        self.assertEqual(verify_numbers("Scored 87 out of 100", {"score": 87}, allow=[100]).unverified, [])
        self.assertEqual(fact_numbers({"ok": True, "n": 2}), [2.0])


class Helpers(unittest.TestCase):
    def test_extract(self):
        values = [c.value for c in extract_numbers("1,250 and 1.2k and 3bn")]
        self.assertEqual(values, [1250, 1200, 3e9])

    def test_cycles(self):
        cyclic = {"a": [{"b": 3}], "c": "saw 12 posts"}
        cyclic["self"] = cyclic
        self.assertEqual(sorted(fact_numbers(cyclic)), [3, 12])

    def test_mark(self):
        self.assertEqual(mark_unverified("Reach 470, not 1,470.", ["470"]),
                         [("Reach ", False), ("470", True), (", not 1,470.", False)])


if __name__ == "__main__":
    unittest.main()
