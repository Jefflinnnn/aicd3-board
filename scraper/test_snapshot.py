"""Tests for scraper/snapshot.py's choice of which rendered pages are kept as a posting's record."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import unittest  # noqa: E402

import snapshot as sn  # noqa: E402

BODY = "Computational Toxicology Intern. " * 20


class SkipReason(unittest.TestCase):
    def test_a_normal_posting_is_kept(self):
        assert sn.skip_reason(200, "Intern - Genentech Careers", BODY) is None

    def test_bot_checks_are_skipped(self):
        assert sn.skip_reason(200, "Just a moment...", "Checking your browser before accessing") == "the site showed a bot check"
        assert sn.skip_reason(200, "Careers", "Please verify you are a human. " + BODY) == "the site showed a bot check"
        assert sn.skip_reason(403, "Careers", BODY) == "the page answered 403"

    def test_closed_missing_and_empty_pages_are_skipped(self):
        assert sn.skip_reason(200, "Careers", "Sorry, this job is no longer accepting applications. " + BODY) == "the page says the job is no longer open"
        assert sn.skip_reason(200, "Page not found", BODY) == "the page says it wasn't found"
        assert sn.skip_reason(404, "Careers", BODY) == "the page answered 404"
        assert sn.skip_reason(200, "Careers", "Loading…") == "the page came back nearly empty"


if __name__ == "__main__":
    unittest.main()
