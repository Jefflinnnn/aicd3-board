"""Offline tests: fixtures mirror real responses captured from the sites in Oct 2026."""
import re
import json
import unittest
from unittest import mock

import requests

import pharma_internships as pi


def make_resp(url, status=200, body="", ctype="application/json", method="GET"):
    r = requests.Response()
    r.status_code = status
    r.url = url
    r._content = body.encode() if isinstance(body, str) else body
    r.headers["Content-Type"] = ctype
    r.request = requests.Request(method, url).prepare()
    return r


class FakeClient(pi.PoliteClient):
    """Routes requests to handler(method, url, kwargs) -> Response; no network, no sleeping."""

    def __init__(self, handler):
        super().__init__(min_delay=0, max_delay=0)
        self.handler, self.calls = handler, []

    def _pace(self, url):
        pass

    def request(self, method, url, **kw):
        self.calls.append((method, url, kw))
        resp = self.handler(method, url, kw)
        self._check_block(resp)
        return resp

    def probe(self, url, **kw):
        return self.request("GET", url, **kw)


def wd_posting(title, path, loc="US - New York - New York City"):
    return {"title": title, "externalPath": path, "locationsText": loc,
            "postedOn": "Posted 3 Days Ago", "bulletFields": [path.rsplit("_", 1)[-1]]}


class TitleFilter(unittest.TestCase):
    def test_positive(self):
        for t in ["Undergrad Intern – Finance (Summer 2027)", "Spring Co-Op 2027, Process Development",
                  "2027 Packaging Co Op Jan June", "Finance & Controlling Internship",
                  "Praktikum / Werkstudent (all genders)", "MBA Intern – Commercial Leadership Program",
                  "Lilly Research Laboratories TDA - 2027 Summer Undergraduate Internship",
                  "Internship_核酸分析高感度分析法の構築", "Alternant(e) Technicien Contrôle Qualité"]:
            self.assertTrue(pi.is_internship(t), t)

    def test_negative(self):
        for t in ["International Mobility Expert", "Senior Internal Investigator",
                  "Manager / Consultant Internal Consulting", "Director, Internal Audit",
                  "Associate Director, International Marketing", "Clinical Trial Manager"]:
            self.assertFalse(pi.is_internship(t), t)


class Category(unittest.TestCase):
    def test_pipeline_area_in_title_beats_ai(self):
        self.assertEqual(pi.guess_category("Intern - Research - Drug Metabolism - AI"), "discovery")
        self.assertEqual(pi.guess_category("Intern - Research - Clinical Virology - AI"), "development")
        self.assertEqual(pi.guess_category("Software Engineering Intern"), "tech")


class StartWindow(unittest.TestCase):
    def test_phrasings(self):
        cases = {
            "Must be able to commit to a full-time internship lasting 10–12 consecutive weeks between May and August.": (5, 7),
            "Available to work full-time for 10-12 weeks beginning in May or June of 2027": (5, 6),
            "Available for a 12 week internship beginning in late May or early June 2027": (5, 6),
            "for 12 weeks starting May 26, 2027.": (5, 5),
            "during the months of June – August 2027": (6, 7),
            "Program Dates: Monday June 1, 2027 - Friday, August 14, 2027.": (6, 6),
            "Our Co-op positions are full-time and onsite from January-August (Spring-Summer), "
            "May/June-December (Summer-Fall) and August-December (Fall).": (1, 8),
            "This application is for a 6-month student role from January - June 2027. Resume review begins in October 2026.": (1, 1),
        }
        for text, want in cases.items():
            self.assertEqual(pi.start_window(text), want, text)

    def test_not_a_start(self):
        for text in ("Expected graduation date between December 2026 – June 2027", "You may apply now; graduating before June 2027",
                     "Summer 2027 internship", ""):
            self.assertEqual(pi.start_window(text), (None, None), text)

    def test_in_import_record(self):
        rec = pi.to_import_record(pi.Posting("Gilead Sciences", "Intern - Research - Drug Metabolism - AI",
                                             description="10–12 consecutive weeks between May and August."))
        self.assertEqual((rec["start_from"], rec["start_to"], rec["category"]), (5, 7, "discovery"))


class BlockDetection(unittest.TestCase):
    def test_403(self):
        with self.assertRaises(pi.BlockedError):
            pi.PoliteClient._check_block(make_resp("https://x.test/a", 403, "<html>Access Denied</html>", "text/html"))

    def test_cloudflare_challenge_200(self):
        body = '<html><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page"></script></html>'
        with self.assertRaises(pi.BlockedError):
            pi.PoliteClient._check_block(make_resp("https://x.test/a", 200, body, "text/html"))

    def test_cloudflare_background_script_on_a_normal_page_passes(self):
        # Eli Lilly's Workday (12 Oct 2026): a 200 page that only loads Cloudflare's JS-detection script
        body = ("<html><title></title><script>window.__CF$cv$params={r:'a49c'};var a=document.createElement('script');"
                "a.src='/cdn-cgi/challenge-platform/scripts/jsd/main.js';</script></html>")
        pi.PoliteClient._check_block(make_resp("https://lilly.wd115.myworkdayjobs.com/CMP", 200, body, "text/html"))

    def test_cloudflare_interstitial_403_names_the_reason(self):
        body = "<html><title>Just a moment...</title><script>window._cf_chl_opt={}</script></html>"
        with self.assertRaises(pi.BlockedError) as e:
            pi.PoliteClient._check_block(make_resp("https://x.test/a", 403, body, "text/html"))
        self.assertIn("HTTP 403", str(e.exception))

    def test_normal_page_passes(self):
        pi.PoliteClient._check_block(make_resp("https://x.test/a", 200, "<html><h1>Jobs</h1></html>", "text/html"))
        pi.PoliteClient._check_block(make_resp("https://x.test/a", 200, '{"jobs": []}'))


class Workday(unittest.TestCase):
    def test_paginates_filters_dedupes(self):
        pages = {
            0: {"total": 45, "jobPostings": [wd_posting("Undergrad Intern – Finance (Summer 2027)", "/job/A_R-1"),
                                             wd_posting("International Tax Manager", "/job/B_R-2")]},
            20: {"total": 0, "jobPostings": [wd_posting("Grad Intern – Data Scientist", "/job/C_R-3")]},
            40: {"total": 0, "jobPostings": [wd_posting("Spring Co-Op 2027, Biologics MSAT", "/job/D_R-4")]},
        }

        def handler(method, url, kw):
            if method == "GET":
                return make_resp(url, 200, "<html>board</html>", "text/html")
            body = kw["json"]
            self.assertLessEqual(body["limit"], 20)
            return make_resp(url, 200, json.dumps(pages.get(body["offset"], {"total": 0, "jobPostings": []})),
                             method="POST")

        client = FakeClient(handler)
        cfg = {"boards": [("amgen", "wd1", "Careers")]}
        got = pi.scrape_workday(client, "Amgen", cfg, details=False)
        self.assertEqual(sorted(p.title for p in got),
                         ["Grad Intern – Data Scientist", "Spring Co-Op 2027, Biologics MSAT",
                          "Undergrad Intern – Finance (Summer 2027)"])
        self.assertTrue(all(p.url.startswith("https://amgen.wd1.myworkdayjobs.com/Careers/job/") for p in got))
        posts = [c for c in client.calls if c[0] == "POST"]
        self.assertEqual(len(posts), 3 * len(pi.WORKDAY_TERMS))  # stops at total=45 for each term
        self.assertEqual(posts[0][1], "https://amgen.wd1.myworkdayjobs.com/wday/cxs/amgen/Careers/jobs")

    def test_host_migration_fallback(self):
        def handler(method, url, kw):
            if method == "GET":
                return make_resp(url, 500 if ".wd5." in url else 200, "<html></html>", "text/html")
            return make_resp(url, 200, json.dumps({"total": 1, "jobPostings": [
                wd_posting("Intern", "/job/Intern_R-105247", "Singapore")]}), method="POST")

        client = FakeClient(handler)
        got = pi.scrape_workday(client, "Eli Lilly",
                                {"boards": [("lilly", "wd5", "CMP")], "alt_hosts": ["wd115"]}, False)
        self.assertEqual(got[0].url, "https://lilly.wd115.myworkdayjobs.com/CMP/job/Intern_R-105247")

    def test_blocked_api_falls_back_to_sitemap(self):
        sitemap = """<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
        <url><loc>https://pfizer.wd1.myworkdayjobs.com/PfizerCareers/job/United-States---New-York---New-York-City/VP--Head-of-R-D-Clinical-Creation-Center_4964768-2</loc></url>
        <url><loc>https://pfizer.wd1.myworkdayjobs.com/PfizerCareers/job/United-States---Connecticut---Groton/Summer-2027-Intern--Medicinal-Chemistry_4970001</loc></url>
        <url><loc>https://pfizer.wd1.myworkdayjobs.com/PfizerCareers/job/Digital-Intern_4970002-1</loc></url>
        </urlset>"""

        def handler(method, url, kw):
            if method == "POST":
                return make_resp(url, 403, "<html>Access Denied</html>", "text/html", "POST")
            if url.endswith("siteMap.xml"):
                return make_resp(url, 200, sitemap, "application/xml")
            return make_resp(url, 200, "<html></html>", "text/html")

        got = pi.scrape_workday(FakeClient(handler), "Pfizer",
                                {"boards": [("pfizer", "wd1", "PfizerCareers")]}, False)
        by_title = {p.title: p for p in got}
        self.assertEqual(set(by_title), {"Summer 2027 Intern, Medicinal Chemistry", "Digital Intern"})
        p = by_title["Summer 2027 Intern, Medicinal Chemistry"]
        self.assertEqual((p.location, p.req_id), ("United States - Connecticut - Groton", "4970001"))
        self.assertEqual(by_title["Digital Intern"].location, "")

    def test_detail_enrichment(self):
        detail = {"jobPostingInfo": {"title": "Undergrad Intern – Finance (Summer 2027)",
                                     "location": "United States - Remote", "jobReqId": "R-254668",
                                     "startDate": "2026-09-01", "timeType": "Full time",
                                     "remoteType": "Remote",
                                     "country": {"descriptor": "United States of America"}}}

        def handler(method, url, kw):
            if method == "POST":
                return make_resp(url, 200, json.dumps({"total": 1, "jobPostings": [
                    wd_posting("Undergrad Intern – Finance (Summer 2027)",
                               "/job/United-States---Remote/Undergrad-Intern---Finance--Summer-2027-_R-254668")]}),
                                 method="POST")
            if "/wday/cxs/" in url:
                return make_resp(url, 200, json.dumps(detail))
            return make_resp(url, 200, "<html></html>", "text/html")

        got = pi.scrape_workday(FakeClient(handler), "Amgen", {"boards": [("amgen", "wd1", "Careers")]}, True)
        self.assertEqual(got[0].req_id, "R-254668")
        self.assertEqual(got[0].extra["country"], "United States of America")


class Greenhouse(unittest.TestCase):
    def test_filters(self):
        body = {"jobs": [
            {"absolute_url": "https://www.revmed.com/careers-list/?gh_jid=1", "id": 1,
             "location": {"name": "Redwood City, California, United States"},
             "requisition_id": "P3051", "title": "Application Administrator II",
             "first_published": "2026-08-11T21:13:08-04:00"},
            {"absolute_url": "https://www.revmed.com/careers-list/?gh_jid=2", "id": 2,
             "location": {"name": "Redwood City, California, United States"},
             "requisition_id": "P4000", "title": "Summer Intern, Medicinal Chemistry",
             "first_published": "2026-10-01T10:00:00-04:00"}]}
        client = FakeClient(lambda m, u, k: make_resp(u, 200, json.dumps(body)))
        got = pi.scrape_greenhouse(client, "Revolution Medicines", {"token": "revolutionmedicines"}, False)
        self.assertEqual([(p.title, p.req_id, p.posted) for p in got],
                         [("Summer Intern, Medicinal Chemistry", "P4000", "2026-10-01")])
        self.assertIn("boards-api.greenhouse.io/v1/boards/revolutionmedicines/jobs", client.calls[0][1])


SF_HTML_TILES = """<html><body>
<div class="pagination-label">Showing 1 to 25 of 26 Jobs</div>
<ul id="job-tile-list">
 <li class="job-tile"><div class="tile-title"><a class="jobTitle-link"
     href="/job/Wroc%C5%82aw-International-Mobility-Expert-Pola/1444650133/">International Mobility Expert</a></div>
   <div id="job-1-desktop-section-location-value" class="section-value location">Location Wrocław, Poland, Dolnoslaskie</div></li>
 <li class="job-tile"><div class="tile-title"><a class="jobTitle-link"
     href="/job/Columbus-Intern-Supply-Chain-Management-Unit/1438182733/">Intern - Supply Chain Management</a>
     <a class="jobTitle-link" href="/job/Columbus-Intern-Supply-Chain-Management-Unit/1438182733/">Intern - Supply Chain Management</a></div>
   <div class="section-value location">Location Columbus, United States, Ohio</div></li>
</ul></body></html>"""

SF_HTML_TABLE = """<html><body><span class="paginationLabel">Results <b>26 – 26</b> of <b>26</b></span>
<table id="searchresults"><tr class="data-row">
<td class="colTitle"><span class="jobTitle hidden-phone"><a href="/job/Ingelheim-Praktikum-Biotech-Germ/1444000001/" class="jobTitle-link">Praktikum Biotech (m/w/d)</a></span></td>
<td class="colLocation hidden-phone"><span class="jobLocation">Ingelheim, DE</span></td>
<td class="colDate hidden-phone"><span class="jobDate">Oct 2, 2026</span></td></tr></table></body></html>"""


class SuccessFactors(unittest.TestCase):
    def test_parse_tile_layout(self):
        rows, total = pi.parse_successfactors(SF_HTML_TILES, "https://jobs.boehringer-ingelheim.com")
        self.assertEqual(total, 26)
        self.assertEqual(len(rows), 2)  # duplicate link collapsed
        self.assertEqual(rows[1]["location"], "Columbus, United States, Ohio")
        self.assertEqual(rows[1]["req_id"], "1438182733")

    def test_parse_table_layout(self):
        rows, total = pi.parse_successfactors(SF_HTML_TABLE, "https://jobs.boehringer-ingelheim.com")
        self.assertEqual(total, 26)
        self.assertEqual(rows[0]["location"], "Ingelheim, DE")
        self.assertEqual(rows[0]["posted"], "Oct 2, 2026")

    def test_scrape_paginates(self):
        def handler(method, url, kw):
            return make_resp(url, 200, SF_HTML_TILES if "startrow=0" in url else SF_HTML_TABLE, "text/html")

        client = FakeClient(handler)
        cfg = {"base": "https://jobs.boehringer-ingelheim.com", "terms": ["intern"]}
        got = pi.scrape_successfactors(client, "Boehringer Ingelheim", cfg, False)
        self.assertEqual(sorted(p.title for p in got),
                         ["Intern - Supply Chain Management", "Praktikum Biotech (m/w/d)"])
        self.assertEqual(len(client.calls), 2)
        self.assertTrue(all("/services/" not in c[1] for c in client.calls))  # robots.txt


class AbbVie(unittest.TestCase):
    def test_sitemap_index(self):
        index = """<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
          <sitemap><loc>https://careers.abbvie.com/en/vacanciessitemap.xml</loc></sitemap>
          <sitemap><loc>https://careers.abbvie.com/en/contentsitemap.xml</loc></sitemap></sitemapindex>"""
        vac = """<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
          <url><loc>https://careers.abbvie.com/en/job/veteran-skillbridge-program-intern-in-north-chicago-il-jid-2680</loc></url>
          <url><loc>https://careers.abbvie.com/en/job/director-clinical-pharmacology-in-north-chicago-il-jid-19320</loc></url>
          <url><loc>https://careers.abbvie.com/en/job/2027-packaging-co-op-jan-june-in-north-chicago-il-jid-30760</loc></url>
          <url><loc>https://careers.abbvie.com/en/job/werkstudent-all-genders-im-bereich-procurement-in-ludwigshafen-rp-jid-30480</loc></url>
          <url><loc>https://careers.abbvie.com/en/job/2027-business-technology-solutions-intern-data-and-software-engineering-undergraduate-in-north-chicago-il-jid-31287</loc></url>
          <url><loc>https://careers.abbvie.com/en/job/senior-auditor-compliance-internal-audit-in-north-chicago-il-jid-25053</loc></url>
        </urlset>"""

        def handler(method, url, kw):
            self.assertNotIn("/jobs?", url)  # disallowed by robots.txt
            return make_resp(url, 200, index if url.endswith("/sitemap.xml") else vac, "text/xml")

        client = FakeClient(handler)
        got = pi.scrape_abbvie_sitemap(client, "AbbVie", {"sitemap": "https://careers.abbvie.com/sitemap.xml"}, False)
        titles = {p.title: p for p in got}
        self.assertEqual(len(got), 4)
        self.assertIn("Veteran Skillbridge Program Intern", titles)
        self.assertEqual(titles["Veteran Skillbridge Program Intern"].location, "North Chicago IL")
        self.assertEqual(titles["Veteran Skillbridge Program Intern"].req_id, "jid-2680")
        self.assertIn("2027 Packaging Co-op Jan June", titles)
        self.assertFalse(any("contentsitemap" in c[1] for c in client.calls))


class EndToEnd(unittest.TestCase):
    def test_run_reports_blocked_and_continues(self):
        def handler(method, url, kw):
            if "greenhouse" in url:
                return make_resp(url, 200, json.dumps({"jobs": [{"title": "Summer Intern", "id": 9,
                                                                 "absolute_url": "https://x/9",
                                                                 "location": {"name": "Remote (United States)"}}]}))
            return make_resp(url, 403, "<html>Access Denied</html>", "text/html", method)

        postings, status = pi.run(["Pfizer", "Revolution Medicines"], False, True, FakeClient(handler))
        self.assertTrue(status["Pfizer"].startswith("BLOCKED"))
        self.assertEqual(status["Revolution Medicines"], "ok (1)")
        self.assertEqual(postings[0].title, "Summer Intern")

    def test_us_filter(self):
        for loc in ["US - California - Thousand Oaks", "United States - Remote", "North Chicago, IL",
                    "Remote (United States)", "USA - Massachusetts - Lexington"]:
            self.assertTrue(pi.US_RE.search(loc), loc)
        for loc in ["Wrocław, Poland, Dolnoslaskie", "Singapore", "Basel, Switzerland"]:
            self.assertFalse(pi.US_RE.search(loc), loc)


class Details(unittest.TestCase):
    DESC = ("<p><b>Program Overview</b></p><p>Join Amgen's summer 2027 internship. You will work on real projects.</p>"
            "<p><b>What You Will Do</b></p><ul><li>Build data pipelines</li><li>Present results to leadership</li></ul>"
            "<p><b>Program Eligibility Requirements:</b></p><ul><li>Enrolled in a BS program</li></ul>"
            "<p>The base pay range for this opportunity is $28.87 per hour.</p>")

    def test_html_to_text_and_sections(self):
        text = pi.html_to_text(self.DESC)
        self.assertIn("• Build data pipelines", text)
        sec = pi.extract_sections(text)
        self.assertEqual(sec["resp"], ["Build data pipelines", "Present results to leadership"])
        self.assertEqual(sec["quals"], ["Enrolled in a BS program"])

    def test_pay(self):
        self.assertEqual(pi.extract_pay("base pay range is $28.87 per hour."), "$28.87 per hour")
        self.assertEqual(pi.extract_pay("Pay: $45 - $55/hr plus housing"), "$45 - $55/hr")
        self.assertEqual(pi.extract_pay("salary range of $60,000 to $75,000 USD per year"), "$60,000 to $75,000 USD per year")
        self.assertEqual(pi.extract_pay("no pay listed, see $1 coffee"), "")

    def test_posted(self):
        from datetime import date
        d = date(2026, 10, 8)
        self.assertEqual(pi.posted_to_date("Posted Today", d), "2026-10-08")
        self.assertEqual(pi.posted_to_date("Posted 3 Days Ago", d), "2026-10-05")
        self.assertEqual(pi.posted_to_date("Posted 30+ Days Ago", d), "2026-09-08")
        self.assertEqual(pi.posted_to_date("2026-09-01T00:00:00", d), "2026-09-01")

    def test_stage_wording(self):
        self.assertFalse(pi.is_internship("Director, Late-Stage Oncology"))
        self.assertTrue(pi.is_internship("Stage 6 mois - Data Science (F/H)"))
        self.assertTrue(pi.is_internship("Pflichtpraktikant (m/w/d) Qualitätskontrolle"))

    def test_workday_details_and_student_board(self):
        detail = {"jobPostingInfo": {"title": "Research Associate", "location": "US - Indianapolis",
                                     "additionalLocations": ["US - Boston"], "jobReqId": "R-1",
                                     "startDate": "2026-10-01", "remoteType": "Hybrid",
                                     "jobDescription": self.DESC}}

        def handler(method, url, kw):
            if method == "POST":
                self.assertEqual(kw["json"]["searchText"], "")   # student board: list everything
                return make_resp(url, 200, json.dumps({"total": 1, "jobPostings": [
                    wd_posting("Research Associate", "/job/x/Research-Associate_R-1")]}), method="POST")
            if "/wday/cxs/" in url:
                return make_resp(url, 200, json.dumps(detail))
            return make_resp(url, 200, "<html></html>", "text/html")

        got = pi.scrape_workday(FakeClient(handler), "Eli Lilly",
                                {"boards": [("lilly", "wd115", "CMP", {"all": True})]}, True)
        p = got[0]
        self.assertEqual(p.title, "Research Associate")       # kept although the title lacks "intern"
        self.assertEqual(p.locations, ["US - Indianapolis", "US - Boston"])
        self.assertEqual(p.pay, "$28.87 per hour")
        self.assertEqual(p.posted, "2026-10-01")
        rec = pi.to_import_record(p)
        self.assertEqual(rec["company"], "lilly")
        self.assertEqual(rec["mode"], "Hybrid")
        self.assertEqual(rec["first_seen"], "2026-10-01")
        self.assertEqual(rec["responsibilities"], ["Build data pipelines", "Present results to leadership"])
        self.assertIn("summer 2027", rec["description"].lower())

    def test_jsonld_page(self):
        page = """<html><head><script type="application/ld+json">{"@context":"https://schema.org","@type":"JobPosting",
          "title":"Intern","datePosted":"2026-09-30","validThrough":"2026-11-15T00:00:00",
          "description":"&lt;p&gt;Great internship.&lt;/p&gt;",
          "baseSalary":{"@type":"MonetaryAmount","currency":"USD","value":{"@type":"QuantitativeValue","minValue":30,"maxValue":40,"unitText":"HOUR"}}}
          </script></head><body><h1>Intern</h1></body></html>"""
        client = FakeClient(lambda m, u, k: make_resp(u, 200, page, "text/html"))
        p = pi.Posting(company="Boehringer Ingelheim", title="Intern", url="https://jobs.example.com/job/1/")
        pi.enrich_from_page(client, p, (".jobdescription",))
        self.assertEqual((p.deadline, p.posted, p.pay), ("2026-11-15", "2026-09-30", "$30 - $40 per hour"))
        self.assertEqual(p.description, "Great internship.")


class Parallel(unittest.TestCase):
    def test_workers_run_companies_side_by_side(self):
        import threading
        seen = set()

        class Clonable(FakeClient):
            def clone(self):
                seen.add(threading.get_ident())
                return self

        def handler(method, url, kw):
            return make_resp(url, 200, json.dumps({"jobs": [{"title": "Summer Intern", "id": 1, "absolute_url": url,
                                                             "location": {"name": "Boston, MA"}}]}))
        orig = dict(pi.COMPANIES)
        try:
            pi.COMPANIES.update({f"G{i}": {"id": f"g{i}", "platform": "greenhouse", "token": f"t{i}"} for i in range(4)})
            got, status = pi.run([f"G{i}" for i in range(4)], False, False, Clonable(handler), workers=4)
        finally:
            pi.COMPANIES.clear()
            pi.COMPANIES.update(orig)
        self.assertEqual(len(got), 4)
        self.assertTrue(all(v == "ok (1)" for v in status.values()))


def phenom_page(ddo):
    return ('<html><head><script>var phApp = phApp || {};\nphApp.ddo = ' + json.dumps(ddo) +
            '; phApp.experimentData = {};</script></head><body></body></html>')


GENE_SEARCH = phenom_page({"siteConfig": {"note": "braces { in } strings and \\\"quotes\\\""},
                           "eagerLoadRefineSearch": {"totalHits": 3, "data": {"jobs": [
    {"jobId": "202610-125229", "reqId": "202610-125229", "title": "2027 Spring Intern - GenAI Applications",
     "jobUrl": "https://careers.gene.com/us/en/job/202610-125229/2027-Spring-Intern-GenAI-Applications",
     "postedDate": "2026-10-05T00:00:00.000+0000", "multi_location": ["South San Francisco, California, United States of America"]},
    {"jobId": "202609-123586", "title": "Measurement Analytics & Insights Senior Manager",
     "jobUrl": "https://careers.gene.com/us/en/job/202609-123586/x", "postedDate": "2026-10-02T00:00:00.000+0000"},
    {"jobId": "202609-124239", "title": "2027 Summer Intern - Quality Control",
     "jobUrl": "https://careers.gene.com/us/en/job/202609-124239/2027-Summer-Intern-Quality-Control",
     "postedDate": "2026-10-05T00:00:00.000+0000", "multi_location": [{"location": "Hillsboro, Oregon, United States of America"}]}]}}})
GENE_JOB = phenom_page({"jobDetail": {"data": {"job": {
    "description": "<p>The Position</p><ul><li>Build agents</li></ul><p>The expected salary range is $52.00 per hour.</p>",
    "multi_location": [{"location": "South San Francisco, California, United States of America"}]}}}})
WORKDAY_DOWN = "<html><title>Workday is currently unavailable.</title><body>We are experiencing a service interruption.</body></html>"


class Phenom(unittest.TestCase):
    def test_parse_ddo_handles_braces_and_quotes_in_strings(self):
        ddo = pi.parse_phenom_ddo(GENE_SEARCH)
        self.assertEqual(ddo["eagerLoadRefineSearch"]["totalHits"], 3)
        self.assertIn("{ in }", ddo["siteConfig"]["note"])

    def test_scrape_with_details(self):
        def handler(method, url, kw):
            return make_resp(url, 200, GENE_SEARCH if "search-results" in url else GENE_JOB, "text/html")
        cfg = {"base": "https://careers.gene.com", "path": "/us/en", "terms": ["intern"]}
        got = pi.scrape_phenom(FakeClient(handler), "Genentech", cfg, True)
        self.assertEqual(sorted(p.req_id for p in got), ["202609-124239", "202610-125229"])  # manager role filtered out
        genai = next(p for p in got if p.req_id == "202610-125229")
        self.assertEqual((genai.posted, genai.pay), ("2026-10-05", "$52.00 per hour"))
        self.assertIn("• Build agents", genai.description)
        self.assertEqual(pi.to_import_record(genai)["locations"], ["South San Francisco, CA"])

    def test_job_without_job_url_gets_its_link_from_job_seq_no(self):
        # jobs.merck.com leaves jobUrl empty; /job/<jobSeqNo> opens the page
        search = phenom_page({"eagerLoadRefineSearch": {"totalHits": 1, "data": {"jobs": [
            {"reqId": "R413328", "jobSeqNo": "MERCUSR413328ENUS", "jobUrl": None, "title": "2027 Future Talent Program - Intern",
             "multi_location": ["Rahway, New Jersey, United States of America"]}]}}})
        cfg = pi.COMPANIES["Merck"]["fallback"]
        got = pi.scrape_phenom(FakeClient(lambda m, url, kw: make_resp(url, 200, search, "text/html")), "Merck", cfg, False)
        self.assertEqual([(p.req_id, p.url) for p in got], [("R413328", "https://jobs.merck.com/us/en/job/MERCUSR413328ENUS")])

    def test_merck_falls_back_to_its_careers_site(self):
        self.assertEqual(pi.COMPANIES["Merck"]["fallback"]["base"], "https://jobs.merck.com")


class Maintenance(unittest.TestCase):
    def test_workday_down_falls_back_to_careers_site(self):
        def handler(method, url, kw):
            if "myworkdayjobs.com" in url:
                return make_resp("https://static.community.workday.com/maintenance-page.html", 403, WORKDAY_DOWN, "text/html", method)
            return make_resp(url, 200, GENE_SEARCH if "search-results" in url else GENE_JOB, "text/html")
        got, status = pi.run(["Genentech"], False, False, FakeClient(handler))
        self.assertEqual(status["Genentech"], "ok (2) via phenom")
        self.assertEqual(len(got), 2)

    def test_maintenance_without_fallback_is_reported_as_unavailable(self):
        def handler(method, url, kw):
            return make_resp("https://static.community.workday.com/maintenance-page.html", 403, WORKDAY_DOWN, "text/html", method)
        _, status = pi.run(["Regeneron"], False, False, FakeClient(handler))
        self.assertTrue(status["Regeneron"].startswith("UNAVAILABLE"), status)

    def test_amgen_falls_back_to_its_radancy_site(self):
        def handler(method, url, kw):
            if "myworkdayjobs.com" in url:
                return make_resp("https://static.community.workday.com/maintenance-page.html", 403, WORKDAY_DOWN, "text/html", method)
            return make_resp(url, 200, AMGEN_SEARCH, "text/html")
        got, status = pi.run(["Amgen"], False, False, FakeClient(handler))
        self.assertEqual(status["Amgen"], "ok (2) via radancy")
        self.assertEqual(len(got), 2)


def amgen_item(jid, title, loc, posted):
    return (f'<li><a href="/en/job/thousand-oaks/x/87/{jid}" data-job-id="{jid}">'
            f'<span class="job-date-posted">{posted}</span><h3>{title}</h3>'
            f'<span class="job-location">{loc}</span></a></li>')


AMGEN_SEARCH = ('<html><body><section id="search-results" data-total-job-results="3" data-total-pages="1" '
                'data-records-per-page="12" data-current-page="1"><ul id="search-results-list">'
                + amgen_item("1001", "Amgen Scholars Intern - Process Development", "US - California - Thousand Oaks / and 3 other locations", "Aug. 31, 2026")
                + amgen_item("1002", "Senior Manager, Regulatory Affairs", "US - Massachusetts - Cambridge", "Sep. 2, 2026")
                + amgen_item("1003", "2027 Summer Intern - Data Science", "US - New Jersey - Rahway", "October 1, 2026")
                + '</ul></section></body></html>')
AMGEN_JOB = ('<html><body><main><div class="ats-description"><p>Join us.</p><ul><li>Analyze data</li></ul></div>'
             '<span class="job-id">Job ID R-254668</span></main></body></html>')


class Radancy(unittest.TestCase):
    def test_dates_and_locations(self):
        self.assertEqual(pi.radancy_date("Aug. 31, 2026"), "2026-08-31")
        self.assertEqual(pi.radancy_date("September 3, 2026"), "2026-09-03")
        self.assertEqual(pi.radancy_date("10/01/2026"), "2026-10-01")
        self.assertEqual(pi.radancy_date("soon"), "")
        self.assertEqual(pi._radancy_locations("US - California - Thousand Oaks / and 3 other locations"),
                         ["US - California - Thousand Oaks"])

    def test_scrape_stops_at_the_terms_result_count(self):
        urls = []

        def handler(method, url, kw):
            urls.append(url)
            return make_resp(url, 200, AMGEN_JOB if "/job/" in url else AMGEN_SEARCH, "text/html")
        cfg = {"base": "https://careers.amgen.com", "path": "/en/search-jobs", "terms": ["intern"]}
        got = pi.scrape_radancy(FakeClient(handler), "Amgen", cfg, True)
        self.assertEqual([u for u in urls if "search-jobs" in u], ["https://careers.amgen.com/en/search-jobs/intern"])
        self.assertEqual(sorted(p.title for p in got), ["2027 Summer Intern - Data Science",
                                                        "Amgen Scholars Intern - Process Development"])
        p = next(p for p in got if "Scholars" in p.title)
        self.assertEqual((p.posted, p.req_id), ("2026-08-31", "R-254668"))
        self.assertIn("• Analyze data", p.description)
        self.assertEqual(pi.to_import_record(p)["locations"], ["Thousand Oaks, CA"])


def abbvie_tile(jid, title, loc, pay, mode, jobtype, rid, expiry="01/01/0001"):
    item = lambda cls, label, value: (f'<div class="attrax-vacancy-tile__{cls} attrax-vacancy-tile__item">'
                                      f'<p class="attrax-vacancy-tile__item-label"> {label} </p>'
                                      f'<p class="attrax-vacancy-tile__item-value"> {value} </p></div>')
    return (f'<div class="attrax-vacancy-tile attrax-vacancy-tile--intern" data-jobid="{jid}">'
            f'<a class="attrax-vacancy-tile__title attrax-vacancy-tile__item attrax-button" href="/en/job/x-jid-{jid}">{title}</a>'
            f'<div class="attrax-vacancy-tile__salary attrax-vacancy-tile__item"><p class="attrax-vacancy-tile__salary-label attrax-vacancy-tile__item-label"> Salary </p>'
            f'<p class="attrax-vacancy-tile__salary-value attrax-vacancy-tile__item-value">{pay}</p></div>'
            + item("location-freetext", "Location", loc)
            + f'<div class="attrax-vacancy-tile__option-work-location-type attrax-vacancy-tile__item"><p class="attrax-vacancy-tile__item-label"> Work location type </p><div class="attrax-vacancy-tile__item-valueset"><p class="attrax-vacancy-tile__item-value"> {mode} </p></div></div>'
            + f'<div class="attrax-vacancy-tile__option-job-type attrax-vacancy-tile__item"><p class="attrax-vacancy-tile__item-label"> Job Type </p><div class="attrax-vacancy-tile__item-valueset"><p class="attrax-vacancy-tile__item-value"> {jobtype} </p></div></div>'
            + item("reference", "Job ID", "3526b173-a7a5-4a8c-a530-9f5299b90abe")
            + item("externalreference", "Job ID", rid)
            + item("expiry", "Expiry Date", expiry)
            + '</div>')


ABBVIE_PAGE1 = ('<html><body><span class="attrax-pagination__total-results"> 12 result(s) </span>'
                + abbvie_tile(33570, "2027 Global Supply Chain Intern (Undergraduate)", "North Chicago, IL", "$21 - $37.8", "Hybrid", "Intern", "R00151172", "12/15/2026")
                + abbvie_tile(34139, "Front Desk Specialist (Maternity Backfill)", "Dubai, Dubai", "", "Hybrid", "Full time", "R00150000")
                + '</body></html>')
ABBVIE_PAGE2 = ('<html><body><span class="attrax-pagination__total-results"> 12 result(s) </span>'
                + abbvie_tile(33457, "Discover Accounting and Finance at AbbVie 2027", "North Chicago, IL", "$0 - $0", "On-Site", "Intern", "R00151999")
                + '</body></html>')


class AbbVieSearch(unittest.TestCase):
    def test_parse_tiles(self):
        rows, total = pi.parse_abbvie_search(ABBVIE_PAGE1, "https://careers.abbvie.com")
        self.assertEqual(total, 12)
        r = rows[0]
        self.assertEqual((r["title"], r["location"], r["pay"], r["mode"], r["req_id"], r["deadline"]),
                         ("2027 Global Supply Chain Intern (Undergraduate)", "North Chicago, IL", "$21 - $37.8", "Hybrid", "R00151172", "2026-12-15"))
        self.assertEqual(r["url"], "https://careers.abbvie.com/en/job/x-jid-33570")

    def test_only_with_ignore_robots(self):
        calls = []

        def handler(method, url, kw):
            calls.append(url)
            if "/en/jobs?" in url:
                return make_resp(url, 200, ABBVIE_PAGE1 if "page=1" in url else ABBVIE_PAGE2, "text/html")
            return make_resp(url, 200, "<urlset xmlns='http://www.sitemaps.org/schemas/sitemap/0.9'></urlset>", "text/xml")
        got, status = pi.run(["AbbVie"], False, False, FakeClient(handler))
        self.assertFalse(any("/en/jobs?" in u for u in calls))  # default: robots.txt respected
        calls.clear()
        cfg = dict(pi.COMPANIES["AbbVie"])
        cfg["robots_disallowed"] = {**cfg["robots_disallowed"], "terms": ["intern"]}
        orig = pi.COMPANIES["AbbVie"]
        pi.COMPANIES["AbbVie"] = cfg
        try:
            got, status = pi.run(["AbbVie"], False, False, FakeClient(handler), ignore_robots=True)
        finally:
            pi.COMPANIES["AbbVie"] = orig
        self.assertEqual(status["AbbVie"], "ok (2) via abbvie_search (robots.txt ignored)")
        by = {p.req_id: p for p in got}
        self.assertEqual(set(by), {"R00151172", "R00151999"})  # the front-desk job is filtered out
        self.assertEqual(by["R00151999"].pay, "")             # "$0 - $0" means not listed
        self.assertEqual(pi.to_import_record(by["R00151172"])["mode"], "Hybrid")
        self.assertEqual(sum("/en/jobs?" in u for u in calls), 2)  # stops at 12 results = 2 pages


class GreenhouseDeadline(unittest.TestCase):
    def test_application_deadline(self):
        body = {"jobs": [{"title": "Summer Intern, Biology", "id": 7, "absolute_url": "https://x/7", "requisition_id": "P7",
                          "location": {"name": "Redwood City, California, United States"}, "application_deadline": "2026-12-01T00:00:00Z"}]}
        got = pi.scrape_greenhouse(FakeClient(lambda m, u, k: make_resp(u, 200, json.dumps(body))), "Revolution Medicines",
                                   {"token": "revolutionmedicines"}, False)
        self.assertEqual(got[0].deadline, "2026-12-01")


if __name__ == "__main__":
    unittest.main()


NVIDIA_DESC = '<p>By submitting your resume, you acknowledge that your Ph.D. Engineering internship application will be processed in accordance with NVIDIA’s <a href="#">Applicant Privacy Policy</a> and you agree to our <a href="#">Terms of Service</a>. We’ll review resumes on an ongoing basis, and a recruiter may reach out if your experience fits one of our many internship opportunities. </p><p></p><p>NVIDIA pioneered accelerated computing to tackle challenges no one else can solve. Our work in AI and digital twins is transforming the world&#39;s largest industries and profoundly impacting society — from gaming to robotics, self-driving cars to life-saving healthcare, climate change to virtual worlds where we can all connect and create. </p><p></p><p><span><span>Our internships offer an excellent opportunity to expand your career and get hands on experience with one of our industry leading Computer Architecture and Systems teams.<span> </span></span><span>We’re</span><span><span> </span></span><span>seeking</span><span><span> </span>strategic, ambitious, hard-working, collaborative, and creative individuals who are passionate about helping us tackle challenges no one else can solve.</span></span></p><p></p><p>Learn more about <a href="#"><u>Research at NVIDIA</u></a>. </p><p></p><p><b>What you will be doing:</b> </p><div><ul><li><p><span>Design and implement novel ideas in GPU and CPU architectures, systems architectures, operating systems, AI systems, and distributed systems that advance computing, graphics, media processing, and related technologies central to NVIDIA&#39;s business.</span></p></li><li><p><span>Collaborate with other team members, teams, and/or external researchers.</span></p></li><li><p><span>Transfer your research to product groups to enable new products or types of products. Deliverable results include prototypes, patents, products, and/or publishing original research.</span></p></li></ul></div><p></p><div><div><p><b><span>What we need to see:</span></b><span> </span></p></div><div><ul><li><p><span>Must be actively enrolled in a university pursuing a Ph.D. degree in Computer Science, Electrical Engineering, or a related field, for the full duration of the internship; </span><b><span>anticipated graduation date (</span></b><u><span>month and year</span></u><b><span>) </span></b><span>must be clearly indicated on a resume or CV to be considered.</span></p></li><li><p><b><span>Depending on the internship, prior experience or knowledge requirements could</span></b><i><span> </span></i><b><span>include the following programming skills and technologies: </span></b><span>C, C&#43;&#43;, Python, CUDA</span></p></li><li><p><span>Strong background in research with publications at top conferences.</span></p></li><li><p><span>Excellent communication and collaboration skills.</span></p></li></ul></div></div><p></p><div><div><p><b><span>Potential internships require research experience in at least one of the following areas:</span></b></p></div><div><ul><li><p>Chip-level and System-level Architecture</p></li></ul><p>GPU and Multi-GPU Architecture</p><p>Scalable on-chip and off-chip interconnects</p><ul><li><p>Systems for AI/ML</p></li></ul><p>ML for EDA</p></div></div><p></p><p>Click <a href="#"><u>here</u></a><b> </b>to learn more about NVIDIA, our early talent programs, benefits offered to students and other helpful student resources related to our latest technologies and endeavors. </p>Our internship hourly rates are a standard pay based on the position, your location, year in school, degree, and experience. The hourly rate for our interns is 38 USD - 94 USD.<p></p><p>You will also be eligible for Intern <a href="#">benefits</a>.</p>Applications are accepted on an ongoing basis.<p></p><p>This posting is for an existing vacancy. </p><p>NVIDIA uses AI tools in its recruiting processes.</p><p></p>NVIDIA is committed to fostering an inclusive work environment and proud to be an equal opportunity employer. As we highly value diversity in our current and future employees, we do not discriminate on the basis of race, religion, color, national origin, gender, gender expression, sexual orientation, age, marital status, veteran status, disability status or any other characteristic protected by law.<p></p>\n'


class NvidiaDescription(unittest.TestCase):
    """NVIDIA's postings: "What you will be doing" / "What we need to see", privacy small print first,
    and pay written "38 USD - 94 USD" (live posting JR2023856, 12 Oct 2026)."""

    def setUp(self):
        self.text = pi.html_to_text(NVIDIA_DESC)

    def test_requirements_are_qualifications_not_responsibilities(self):
        s = pi.extract_sections(self.text)
        self.assertEqual(len(s["resp"]), 3)
        self.assertTrue(s["resp"][0].startswith("Design and implement novel ideas"))
        self.assertTrue(s["quals"][0].startswith("Must be actively enrolled in a university pursuing a Ph.D."))
        self.assertTrue(any("CUDA" in q for q in s["quals"]))
        self.assertFalse(any("Ph.D." in r for r in s["resp"]))

    def test_summary_skips_the_privacy_small_print(self):
        summary = pi.job_summary(self.text, "NVIDIA", "NVIDIA 2027 Summer Internships: Ph.D. Engineering")
        self.assertTrue(summary.startswith("Our internships offer an excellent opportunity"), summary)
        self.assertNotIn("By submitting", summary)
        self.assertNotIn("hourly", summary)
        self.assertNotIn("following areas", summary)
        self.assertNotIn("benefits", summary)

    def test_pay_with_the_currency_after_the_number(self):
        self.assertEqual(pi.extract_pay(self.text), "$38 - $94/hr")
        self.assertEqual(pi.extract_pay("Pay: $45 - $55/hr"), "$45 - $55/hr")   # the usual form still works

    def test_other_heading_spellings(self):
        s = pi.extract_sections("What you'll be doing:\n• Build models\nWays to stand out from the crowd:\n• PyTorch experience")
        self.assertEqual((s["resp"], s["quals"]), (["Build models"], ["PyTorch experience"]))


class LiveFormats(unittest.TestCase):
    """Formats seen on the live career sites on 12 Oct 2026."""

    def test_us_locations_in_every_site_format(self):
        cases = {"US - Frederick - MD": "Frederick, MD",                 # AstraZeneca
                 "Princeton - NJ - US": "Princeton, NJ",                 # Bristol Myers Squibb
                 "US, Indianapolis IN": "Indianapolis, IN",              # Lilly
                 "US: South San Francisco": "South San Francisco, CA",   # Lilly
                 "USA - Pennsylvania - West Point": "West Point, PA",    # Merck
                 "Ridgefield, CT, United States, Connecticut": "Ridgefield, CT",  # Boehringer
                 "US, CA, Santa Clara": "Santa Clara, CA",               # NVIDIA
                 "US, WA, Redmond": "Redmond, WA",                       # NVIDIA
                 "Washington, DC": "Washington, DC",                     # state name first, but a state code second
                 "China, Shanghai": "China, Shanghai",                   # not the US: unchanged
                 "Cambridge": "Cambridge"}                               # could be anywhere without a country
        for raw, want in cases.items():
            self.assertEqual(pi.normalize_location(raw), want, raw)

    def test_bare_us_cities_get_a_state(self):
        p = pi.Posting(company="Regeneron", title="2027 Co-op Supply Chain", locations=["Warren", "SLEEPY HOLLOW", "Gotham"],
                       extra={"country": "United States of America"},
                       description="When & where:\nLocation: Warren, NJ and Tarrytown / Sleepy Hollow, NY\nGotham, NY office")
        self.assertEqual(pi.us_locations(p), ["Warren, NJ", "Sleepy Hollow, NY", "Gotham, NY"])

    def test_us_only_uses_the_sites_country(self):
        us = pi.Posting(company="Genentech", title="Intern", location="South San Francisco", extra={"country": "United States of America"})
        ie = pi.Posting(company="BMS", title="Intern", location="Cruiserath - IE", extra={"country": "Ireland"})
        unknown = pi.Posting(company="Merck", title="Intern", location="4 Locations")
        self.assertEqual([pi.is_us(x) for x in (us, ie, unknown)], [True, False, True])

    def test_sections_with_each_companys_headings(self):
        text = pi.html_to_text(
            "<p>What You Will Achieve</p><ul><li>Own a launch plan</li></ul>"            # Pfizer
            "<p>Program Highlights</p><ul><li>Networking events</li></ul>"              # Genentech: not a duty
            "<p>Position Requirements:</p><ul><li>Enrolled in a BS program</li></ul>"  # AstraZeneca
            "<p>Must-Have</p><ul><li>Python</li></ul>"                                   # Pfizer
            "<p>What do we offer you?</p><ul><li>Housing stipend</li></ul>"             # GSK: not a qualification
            "<p>Let’s find out if we’re a fit:</p><ul><li>Rising senior</li></ul>")    # Regeneron
        sec = pi.extract_sections(text)
        self.assertEqual(sec, {"resp": ["Own a launch plan"], "quals": ["Enrolled in a BS program", "Python", "Rising senior"]})

    def test_paragraph_bullets(self):  # Lilly writes bullets as "· text" paragraphs
        text = pi.html_to_text("<p>Basic Qualifications</p><p>· Enrolled in an MBA program</p><p>- Graduating by 2028</p>")
        self.assertEqual(pi.extract_sections(text)["quals"], ["Enrolled in an MBA program", "Graduating by 2028"])

    def test_deadlines(self):
        from datetime import date
        today = date(2026, 10, 12)
        self.assertEqual(pi.extract_deadline("*Applications will close on November 22nd at 11:59pm EST", today), "2026-11-22")
        self.assertEqual(pi.extract_deadline("Application deadline: January 5, 2027", today), "2027-01-05")
        self.assertEqual(pi.extract_deadline("We review applications on a rolling basis.", today), "")
        self.assertEqual(pi.sane_deadline("2126-09-24T12:30:22+00:00", today), "")   # AbbVie placeholder
        self.assertEqual(pi.sane_deadline("2026-12-01", today), "2026-12-01")
        self.assertEqual(pi.any_date("Thu Sep 17 00:00:00 UTC 2026"), "2026-09-17")

    def test_workday_end_date_is_the_deadline(self):
        detail = {"jobPostingInfo": {"title": "2027 Summer Intern - Quality Control", "location": "Hillsboro", "jobReqId": "202609-124239",
                                     "startDate": "2026-10-05", "endDate": "2026-10-20", "country": {"descriptor": "United States of America"},
                                     "jobDescription": "<p>The Opportunity</p><ul><li>Run QC assays</li></ul><p>$25.00-$52.00 per hour</p>"}}

        def handler(method, url, kw):
            if method == "POST":
                return make_resp(url, 200, json.dumps({"total": 1, "jobPostings": [
                    wd_posting("2027 Summer Intern - Quality Control", "/job/Hillsboro/QC_202609-124239")]}), method="POST")
            if "/wday/cxs/" in url:
                return make_resp(url, 200, json.dumps(detail))
            return make_resp(url, 200, "<html></html>", "text/html")
        p = pi.scrape_workday(FakeClient(handler), "Genentech", {"boards": [("roche", "wd3", "ROG-A2O-GENE")]}, True)[0]
        rec = pi.to_import_record(p)
        self.assertEqual((rec["deadline"], rec["first_seen"], rec["pay"], rec["req_id"]), ("2026-10-20", "2026-10-05", "$25.00-$52.00 per hour", "202609-124239"))
        self.assertEqual(rec["locations"], ["Hillsboro, OR"])
        self.assertEqual(rec["responsibilities"], ["Run QC assays"])

    def test_page_microdata_and_job_id(self):
        bi = ('<html><body><span itemprop="jobLocation"></span><meta itemprop="datePosted" content="Thu Sep 17 00:00:00 UTC 2026">'
              '<div class="jobdescription"><p>Duties &amp; Responsibilities</p><ul><li>Plan supply</li></ul><p>$24 to $33 per hour</p></div></body></html>')
        p = pi.Posting(company="Boehringer Ingelheim", title="Intern", url="https://jobs.boehringer-ingelheim.com/job/x/1438182733/")
        pi.enrich_from_page(FakeClient(lambda m, u, k: make_resp(u, 200, bi, "text/html")), p, (".jobdescription",))
        self.assertEqual((p.posted, p.pay), ("2026-09-17", "$24 to $33 per hour"))
        amgen = ('<html><head><script type="application/ld+json">{"@type": "JobPosting", "datePosted": "2026-09-01", '
                 '"identifier": {"@type": "PropertyValue", "name": "Job ID", "value": "R-254668"}, "description": "<p>Join us.</p>", '
                 '"baseSalary": {"@type": "MonetaryAmount", "currency": "", "value": {"@type": "QuantitativeValue", "unitText": ""}}}'
                 '</script></head><body></body></html>')
        q = pi.Posting(company="Amgen", title="Undergrad Intern", url="https://careers.amgen.com/en/job/x/87/1")
        pi.enrich_from_page(FakeClient(lambda m, u, k: make_resp(u, 200, amgen, "text/html")), q, ("main",))
        self.assertEqual((q.req_id, q.posted, q.pay), ("R-254668", "2026-09-01", ""))

    def test_lilly_cmp_is_filtered_now(self):
        self.assertEqual(pi.COMPANIES["Eli Lilly"]["boards"], [("lilly", "wd115", "CMP"), ("lilly", "wd115", "LLY")])


class NewCompanies(unittest.TestCase):
    """Gilead, Novartis, Biogen (Workday), Recursion, Generate (Greenhouse), insitro (Ashby), checked live 12 Oct 2026."""

    def test_config(self):
        want = {"Gilead Sciences": ("workday", "gilead"), "Novartis": ("workday", "novartis"), "Biogen": ("workday", "biogen"),
                "Recursion": ("greenhouse", "recursion"), "Generate:Biomedicines": ("greenhouse", "generate"), "insitro": ("ashby", "insitro")}
        for name, (platform, cid) in want.items():
            self.assertEqual((pi.COMPANIES[name]["platform"], pi.COMPANIES[name]["id"]), (platform, cid), name)
        for gone in ("Alnylam", "BioMarin", "Arcus Biosciences", "Dyno Therapeutics"):   # Exelixis came back in Nov 2026
            self.assertNotIn(gone, pi.COMPANIES)

    def test_nvidia_keeps_only_life_science_postings(self):
        cfg = pi.COMPANIES["NVIDIA"]
        self.assertEqual((cfg["platform"], cfg["id"], cfg["boards"][0][:3]), ("workday", "nvidia", ("nvidia", "wd5", "NVIDIAExternalCareerSite")))
        req = re.compile(cfg["require"], re.I)
        self.assertTrue(req.search("Deep Learning Intern, BioNeMo"))
        self.assertTrue(req.search("Research Intern\nModels for drug discovery and protein design"))
        self.assertTrue(req.search("Healthcare AI Intern"))
        self.assertFalse(req.search("ASIC Verification Intern\nWrite testbenches for GPU memory controllers"))

    def test_lilly_tries_chrome_handshake_then_browser_then_phenom(self):
        cfg = pi.COMPANIES["Eli Lilly"]
        self.assertTrue(cfg["impersonate"])
        self.assertEqual([f["platform"] for f in cfg["fallback"]], ["workday_browser", "phenom"])
        self.assertIn(("lilly", "wd115", "CMP"), cfg["fallback"][0]["boards"])   # the US internships are on CMP

    def test_fallback_chain_moves_on_when_a_source_is_blocked(self):
        calls = []
        def blocked(client, company, cfg, details):
            calls.append(cfg["platform"]); raise pi.BlockedError("cf challenge")
        def browser(client, company, cfg, details):
            calls.append(cfg["platform"])
            return [pi.Posting(company=company, title="AI PhD ML Engineering Intern", location="US, Indianapolis IN",
                               url="https://lilly.wd115.myworkdayjobs.com/CMP/job/x_R-1")]
        saved = dict(pi.SCRAPERS)
        try:
            pi.SCRAPERS.update(workday=blocked, workday_browser=browser, phenom=blocked)
            got, status = pi.run(["Eli Lilly"], details=False, us_only=True, client=pi.PoliteClient(0, 0))
        finally:
            pi.SCRAPERS.clear(); pi.SCRAPERS.update(saved)
        self.assertEqual(calls, ["workday", "workday_browser"])   # Phenom not needed once the browser route worked
        self.assertEqual([p.title for p in got], ["AI PhD ML Engineering Intern"])
        self.assertIn("via headless browser", status["Eli Lilly"])

    def test_impersonated_responses_look_like_requests(self):
        class Fake:
            status_code, content, url, reason = 403, b"<html>cf-chl challenge</html>", "https://x.test/a", "Forbidden"
            headers = {"Content-Type": "text/html", "Server": "cloudflare"}
        r = pi.ImpersonatingClient._to_requests("GET", Fake())
        self.assertIsInstance(r, requests.Response)
        self.assertEqual((r.status_code, r.request.method, r.headers["server"]), (403, "GET", "cloudflare"))
        with self.assertRaises(pi.BlockedError):
            pi.PoliteClient._check_block(r)

    def test_talent_pool_postings_are_not_internships(self):
        self.assertFalse(pi.is_internship("Interested in an internship?"))   # Recursion's standing post
        self.assertTrue(pi.is_internship("Co-op, Cell Models and Molecular Biology"))

    def test_greenhouse_several_locations(self):
        body = json.dumps({"jobs": [{"title": "Summer Intern, Computational Biology", "id": 7, "requisition_id": "P3100",
                                     "absolute_url": "https://job-boards.greenhouse.io/recursionpharmaceuticals/jobs/7",
                                     "location": {"name": "New York, New York; Salt Lake City, Utah"},
                                     "first_published": "2026-10-01T00:00:00-04:00", "content": "&lt;p&gt;$30 - $40 per hour&lt;/p&gt;"}]})
        p = pi.scrape_greenhouse(FakeClient(lambda m, u, k: make_resp(u, 200, body)), "Recursion", {"token": "recursionpharmaceuticals"}, True)[0]
        self.assertEqual(pi.to_import_record(p)["locations"], ["New York, NY", "Salt Lake City, UT"])
        self.assertEqual((p.req_id, p.pay), ("P3100", "$30 - $40 per hour"))

    def test_ashby(self):
        body = json.dumps({"jobs": [
            {"id": "0bff19c6-e165-4be7-a32a-6beeffb51ffa", "title": "Machine Learning Intern (Summer 2027)", "employmentType": "Intern",
             "location": "South San Francisco, CA", "secondaryLocations": [{"location": "Remote (US)"}], "isListed": True,
             "publishedAt": "2026-09-21T23:40:31.103+00:00", "workplaceType": "Hybrid",
             "jobUrl": "https://jobs.ashbyhq.com/insitro/0bff19c6-e165-4be7-a32a-6beeffb51ffa",
             "descriptionHtml": "<p>What you'll do</p><ul><li>Train models</li></ul>",
             "compensation": {"compensationTierSummary": "$45 – $55 per hour"}},
            {"id": "1", "title": "Research Associate", "employmentType": "Intern", "isListed": True, "location": "Boston, MA", "jobUrl": "u1"},
            {"id": "2", "title": "Full Stack Software Engineer", "employmentType": "FullTime", "isListed": True, "location": "x", "jobUrl": "u2"}]})
        got = pi.scrape_ashby(FakeClient(lambda m, u, k: make_resp(u, 200, body)), "insitro", {"org": "insitro"}, True)
        self.assertEqual(sorted(p.title for p in got), ["Machine Learning Intern (Summer 2027)", "Research Associate"])  # Ashby says Intern
        rec = pi.to_import_record(next(p for p in got if "Machine" in p.title))
        self.assertEqual((rec["first_seen"], rec["pay"], rec["mode"]), ("2026-09-21", "$45 – $55 per hour", "Hybrid"))
        self.assertEqual(rec["responsibilities"], ["Train models"])

    def test_biogen_headings(self):
        text = pi.html_to_text("<p>Key Deliverables and Responsibilities:</p><ul><li>Culture iPSC lines</li></ul>"
                               "<p>Ideal Candidate:</p><ul><li>Rising senior in biology</li></ul>"
                               "<p>The base compensation range for this role is: $29.00-$33.00</p>")
        self.assertEqual(pi.extract_sections(text), {"resp": ["Culture iPSC lines"], "quals": ["Rising senior in biology"]})
        self.assertEqual(pi.extract_pay(text), "$29.00-$33.00")


class Summaries(unittest.TestCase):
    """The job details pop-up shows the start of the job description, not the company's 'About us'."""

    def test_skips_company_blurb(self):
        text = ("Job Description\nAt Gilead, we’re creating a healthier world for all people. For more than 35 years, we’ve "
                "tackled diseases such as HIV.\nEvery member of Gilead’s team plays a critical role in discovery.\n"
                "Intern - Research - Pathobiology - AI\nAs an intern on the Pathobiology team, you will build deep learning "
                "models for whole-slide images. You will automate image analysis pipelines.\nRequired Qualifications:\n• Python")
        self.assertEqual(pi.job_summary(text, "Gilead Sciences", "Intern - Research - Pathobiology - AI"),
                         "As an intern on the Pathobiology team, you will build deep learning models for whole-slide images. "
                         "You will automate image analysis pipelines.")

    def test_skips_about_sections_and_slogans(self):
        text = ("Join Amgen’s Mission of Serving Patients\nAt Amgen, if you feel like you’re part of something bigger, it’s because "
                "you are.\nWhat You Will Do\nLet’s do this. Let’s change the world. In this vital role you will support financial "
                "planning for Operations.\nWhat You Can Expect of Us\nWe offer competitive benefits.")
        self.assertEqual(pi.job_summary(text, "Amgen", ""), "In this vital role you will support financial planning for Operations.")

    def test_bullets_only(self):
        self.assertEqual(pi.job_summary("The Opportunity\n• Run assays\n• Analyze data", "Genentech", ""), "Run assays. Analyze data.")

    def test_import_record_uses_it(self):
        p = pi.Posting(company="Amgen", title="Intern", description="About Amgen\nAmgen is a pioneer in biotech.\nThe Role\nYou will build ML models.")
        self.assertEqual(pi.to_import_record(p)["description"], "You will build ML models.")


class UndergradOnly(unittest.TestCase):
    def test_left_out(self):
        for t, d in [("Co-op, Cell Models and Molecular Biology", "Six-month co-op."),
                     ("2027 Undergraduate Summer Intern - Data Science", ""),
                     ("Intern - Computational Biology", "Requirements: currently pursuing a B.S. in computer science."),
                     ("Intern - Data Science", "Open to rising juniors and seniors."),
                     ("Summer Intern - Bioinformatics", "Must be enrolled in an undergraduate program in biology."),
                     ("High School Summer Intern", "")]:
            self.assertTrue(pi.undergrad_only(t, d), t)

    def test_kept(self):
        for t, d in [("Co-op - ML Engineering", "Open to undergraduate and graduate students."),
                     ("Intern - Computational Biology", "Currently pursuing a Bachelor's, Master's or Ph.D. in biology."),
                     ("PhD Intern - Machine Learning", ""),
                     ("Intern - Pharmacometrics", "PharmD candidates or graduate students in pharmaceutical sciences."),
                     ("Intern - Data Science", "Build models of clinical trial data."),          # says nothing about level
                     ("Intern - Clinical Data", "Bachelor's degree required; MS degree preferred."),
                     ("International Cooperation Intern", "Recent graduates welcome.")]:
            self.assertFalse(pi.undergrad_only(t, d), t)


class FullTimeRoleMode(unittest.TestCase):
    def tearDown(self):
        pi.set_mode("internship")

    def test_titles(self):
        yes = ["Data Scientist, Clinical Pharmacology", "Associate Scientist II, Bioinformatics", "Biostatistician",
               "Postdoctoral Fellow - Machine Learning", "Machine Learning Engineer", "Statistical Programmer I"]
        no = ["Senior Data Scientist", "Sr. Scientist, Computational Chemistry", "Associate Director, Biostatistics",
              "Principal Statistical Programmer", "Staff ML Engineer", "Team Lead, Bioinformatics", "Research Fellow, AI",
              "Scientist IV, Computational Biology", "Intern - Data Science", "Lab Technician"]
        for t in yes:
            self.assertTrue(pi.is_target_role(t), t)
        for t in no:
            self.assertFalse(pi.is_target_role(t), t)

    def test_mode_switches_the_title_test_and_search_terms(self):
        cfg = {"terms": ["intern", "praktikum"]}
        self.assertTrue(pi.wanted("Data Science Intern"))
        self.assertEqual(pi.search_terms(cfg, ["intern"]), ["intern", "praktikum"])
        pi.set_mode("job")
        self.assertFalse(pi.wanted("Data Science Intern"))
        self.assertTrue(pi.wanted("Data Scientist"))
        self.assertEqual(pi.search_terms(cfg, ["intern"]), pi.JOB_TERMS)
        with self.assertRaises(ValueError):
            pi.set_mode("contract")

    def test_min_years(self):
        self.assertEqual(pi.min_years("PhD with 0-2 years of experience, or MS with 5+ years of relevant industry experience"), 0)
        self.assertEqual(pi.min_years("Requires 8+ years of experience"), 8)
        self.assertEqual(pi.min_years("BS and 6-8 years of pharmaceutical industry experience"), 6)
        self.assertIsNone(pi.min_years("Founded 10 years ago"))


class AddedOct2026(unittest.TestCase):
    """The 31 companies added on 26 Oct 2026: their configs, and the Lever and Eightfold adapters (fixtures mirror
    api.lever.co/v0/postings/tahoebio-ai and talent.bayer.com/api/apply/v2/jobs as fetched that day)."""

    def test_every_company_is_known_to_the_app_and_the_refresh_picture(self):
        import os
        root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
        data = open(os.path.join(root, "lib", "data.ts"), encoding="utf8").read()
        routes = open(os.path.join(root, "components", "RefreshRoutes.tsx"), encoding="utf8").read()
        app_ids = set(re.findall(r'\{ id: "([^"]+)", name:', data[:data.index("DEMO_COMPANIES")]))
        for name, cfg in pi.COMPANIES.items():
            self.assertIn(cfg["id"], app_ids, f"{name}: add it to COMPANIES in lib/data.ts, or imports are refused")
            self.assertIn(f'"{name}"', routes, f"{name}: add it to a group in components/RefreshRoutes.tsx")
            self.assertIn(cfg["platform"], pi.SCRAPERS, name)

    def test_config(self):
        want = {"Johnson & Johnson": ("workday", ("jj", "wd5", "JJ")), "Moderna": ("workday", ("modernatx", "wd1", "M_tx")),
                "Denali Therapeutics": ("workday", ("dnli", "wd1", "Internships")),
                "Maze Therapeutics": ("greenhouse", "mazetherapeutics"), "Calico Life Sciences": ("greenhouse", "calicolabs"),
                "Genesis Molecular AI": ("ashby", "genesis-molecular-ai"), "Tahoe Therapeutics": ("lever", "tahoebio-ai"),
                "GRAIL": ("lever", "grailbio"), "Bayer": ("eightfold", "bayer.com"), "Astellas": ("successfactors", "https://careers.astellas.com")}
        for name, (platform, where) in want.items():
            cfg = pi.COMPANIES[name]
            got = (cfg["boards"][0][:3] if platform == "workday" else cfg.get("token") or cfg.get("org") or cfg.get("site")
                   or cfg.get("domain") or cfg.get("base"))
            self.assertEqual((cfg["platform"], got), (platform, where), name)
        self.assertEqual(pi.COMPANIES["Denali Therapeutics"]["boards"][0][3], {"all": True})   # its student-only board
        self.assertEqual(len({c["id"] for c in pi.COMPANIES.values()}), len(pi.COMPANIES))   # ids are unique

    def test_lever(self):
        body = json.dumps([
            {"id": "8fe3e406-050f-498c-8f75-3cb780dec092", "text": "Machine Learning Intern, Summer 2027",
             "categories": {"commitment": "Intern", "location": "South San Francisco", "team": "ML",
                            "allLocations": ["South San Francisco"]},
             "country": "US", "workplaceType": "onsite", "createdAt": 1790000000000,
             "description": "<div>Build single-cell models.</div>",
             "lists": [{"text": "What you'll do", "content": "<li>Train perturbation models</li>"}],
             "additional": "<div>The pay range is $40 - $50 per hour.</div>",
             "hostedUrl": "https://jobs.lever.co/tahoebio-ai/8fe3e406-050f-498c-8f75-3cb780dec092"},
            {"id": "a", "text": "Research Associate, Summer", "categories": {"commitment": "Intern", "location": "Boston, MA"},
             "hostedUrl": "https://jobs.lever.co/x/a"},
            {"id": "b", "text": "Senior Machine Learning Scientist", "categories": {"commitment": "Full-Time"},
             "hostedUrl": "https://jobs.lever.co/x/b"}])
        client = FakeClient(lambda m, u, k: make_resp(u, 200, body))
        got = pi.scrape_lever(client, "Tahoe Therapeutics", {"site": "tahoebio-ai"}, True)
        self.assertEqual(client.calls[0][1], "https://api.lever.co/v0/postings/tahoebio-ai")
        self.assertEqual(sorted(p.title for p in got), ["Machine Learning Intern, Summer 2027", "Research Associate, Summer"])
        p = next(p for p in got if p.title.startswith("Machine"))
        self.assertTrue(pi.is_us(p))   # "South San Francisco" alone has no state; Lever's country says US
        rec = pi.to_import_record(p)
        self.assertEqual((rec["first_seen"], p.pay, p.req_id), ("2026-09-21", "$40 - $50 per hour", "8fe3e406-050f-498c-8f75-3cb780dec092"))
        self.assertEqual(rec["responsibilities"], ["Train perturbation models"])

    def test_eightfold(self):
        def position(i, name, unit="Pharmaceuticals", loc="Berkeley,California,United States"):
            return {"id": 562949978740000 + i, "name": name, "posting_name": name, "location": loc, "locations": [loc],
                    "business_unit": unit, "t_create": 1791849600, "ats_job_id": str(892000 + i), "display_job_id": str(892000 + i),
                    "work_location_option": "hybrid", "canonicalPositionUrl": f"https://talent.bayer.com/careers/job/{562949978740000 + i}"}
        pages = {0: {"count": 12, "positions": [position(i, f"Data Science Intern {i}") for i in range(9)]
                     + [position(9, "Engineering Technician Intern", "Crop Science", "Chesterfield,Missouri,United States")]},
                 10: {"count": 12, "positions": [position(10, "Statistician Intern"), position(11, "Associate Director, Biostatistics")]}}

        def handler(m, u, k):
            if "/api/apply/v2/jobs/" in u:
                return make_resp(u, 200, json.dumps({"id": 1, "job_description": "<p>Responsibilities:</p><ul><li>Fit PK models</li></ul>"}))
            return make_resp(u, 200, json.dumps(pages[k["params"]["start"]]))
        client = FakeClient(handler)
        cfg = {"base": "https://talent.bayer.com", "domain": "bayer.com", "terms": ["intern"], "skip_business_units": ["Crop Science"]}
        got = pi.scrape_eightfold(client, "Bayer", cfg, True)
        self.assertEqual(len(got), 10)   # 11 interns, less the Crop Science one; the director isn't an internship
        self.assertNotIn("Engineering Technician Intern", [p.title for p in got])
        p = next(p for p in got if p.title == "Statistician Intern")
        self.assertEqual((p.locations, p.posted, p.req_id), (["Berkeley, California, United States"], "2026-10-13", "892010"))
        self.assertEqual(pi.to_import_record(p)["mode"], "Hybrid")
        self.assertEqual(pi.to_import_record(p)["responsibilities"], ["Fit PK models"])
        self.assertTrue(all(c[2]["params"]["domain"] == "bayer.com" for c in client.calls if "/api/apply/v2/jobs" in c[1]))


# --- November 2026: Pinpoint (BigHat) and USAJOBS (FDA) ---
class _R:
    def __init__(s, data, code=200): s._d, s.status_code = data, code
    def json(s): return s._d
    def raise_for_status(s):
        if s.status_code >= 400: raise RuntimeError(s.status_code)
class _C:
    def __init__(s, pages): s.pages, s.calls = pages, []
    def get(s, url, **kw): s.calls.append((url, kw)); return s.pages.pop(0)

PINPOINT_FIXTURE = {"data": [
  {"id": "1", "title": "Machine Learning Intern", "url": "https://bighatbiosciences.pinpointhq.com/en/postings/abc",
   "employment_type": "internship", "deadline_at": "2027-01-15T00:00:00Z", "compensation_visible": True,
   "compensation_minimum": 40, "compensation_maximum": 50, "compensation_currency": "USD", "compensation_frequency": "hour",
   "description": "<p>Build antibody design models.</p>", "key_responsibilities": "<ul><li>Train models</li></ul>",
   "key_responsibilities_header": "Key Responsibilities", "skills_knowledge_expertise": "<ul><li>PhD student in CS</li></ul>",
   "skills_knowledge_expertise_header": "Skills Knowledge and Expertise", "workplace_type": "hybrid",
   "job": {"id": "9", "requisition_id": ""}, "location": {"city": "San Mateo", "province": "CA", "name": "San Mateo, CA"}},
  {"id": "2", "title": "Senior Director, Clinical Operations", "url": "u2", "employment_type": "full_time",
   "job": {"id": "8"}, "location": {"city": "San Mateo", "province": "CA"}}]}

USAJOBS_FIXTURE = {"SearchResult": {"UserArea": {"NumberOfPages": "1"}, "SearchResultItems": [
  {"MatchedObjectId": "111", "MatchedObjectDescriptor": {"PositionID": "FDA-CDER-27-001", "PositionTitle": "Student Trainee (Biologist)",
    "PositionURI": "https://www.usajobs.gov/job/111", "PositionLocationDisplay": "Silver Spring, Maryland",
    "PositionLocation": [{"CityName": "Silver Spring, Maryland", "CountrySubDivisionCode": "Maryland", "CountryCode": "United States"}],
    "PositionRemuneration": [{"MinimumRange": "20.5", "MaximumRange": "26.1", "Description": "Per Hour"}],
    "PublicationStartDate": "2026-11-10T00:00:00.0000", "ApplicationCloseDate": "2026-12-20T23:59:59.9970",
    "QualificationSummary": "Enrolled in a graduate program in biology or bioinformatics.",
    "UserArea": {"Details": {"JobSummary": "Computational toxicology modeling.", "MajorDuties": ["Build QSAR models in Python"], "HiringPath": ["student"]}}}},
  {"MatchedObjectId": "222", "MatchedObjectDescriptor": {"PositionTitle": "Director, Office of Mission IT", "PositionURI": "u",
    "PositionLocation": [{"CityName": "Silver Spring, Maryland", "CountrySubDivisionCode": "Maryland"}],
    "UserArea": {"Details": {"HiringPath": ["public"]}}}}]}}



class NovemberCompanies(unittest.TestCase):
    def test_pinpoint(self):
        ps = pi.scrape_pinpoint(_C([_R(PINPOINT_FIXTURE)]), "BigHat Biosciences", pi.COMPANIES["BigHat Biosciences"], True)
        self.assertEqual([p.title for p in ps], ["Machine Learning Intern"])
        p = ps[0]
        _ = ("PIN", p.location, p.pay, p.deadline, p.req_id, p.extra, "|", p.description[:120].replace("\n"," / "))
        self.assertEqual(p.location, "San Mateo, CA"); self.assertEqual(p.deadline, "2027-01-15")
        self.assertTrue(pi.is_us(p))
        rec = pi.to_import_record(p); _ = ("REC", rec["company"], rec["locations"], rec.get("responsibilities"), rec.get("qualifications"))
    def test_usajobs(self):
        orig = pi.env_value; pi.env_value = {"USAJOBS_API_KEY": "k", "USAJOBS_EMAIL": "e@x"}.get; self.addCleanup(setattr, pi, "env_value", orig)
        c = _C([_R(USAJOBS_FIXTURE)])
        ps = pi.scrape_usajobs(c, "U.S. Food and Drug Administration", pi.COMPANIES["U.S. Food and Drug Administration"], True)
        self.assertEqual([p.title for p in ps], ["Student Trainee (Biologist)"])
        p = ps[0]; _ = ("USA", p.location, p.locations, p.pay, p.posted, p.deadline, p.req_id, p.extra)
        self.assertEqual(c.calls[0][1]["headers"]["Authorization-Key"], "k")
        self.assertTrue(pi.is_us(p))
        rec = pi.to_import_record(p); _ = ("REC", rec["company"], rec["locations"], rec.get("responsibilities"), rec.get("qualifications"), rec.get("deadline"))
    def test_usajobs_no_key(self):
        orig = pi.env_value; pi.env_value = lambda n: ""
        try:
            with self.assertRaises(RuntimeError): pi.scrape_usajobs(_C([]), "x", {"org": "HE36"}, False)
        finally: pi.env_value = orig

    def test_usajobs_interns(self):
        self.assertTrue(pi.usajobs_intern("Student Trainee (Chemist)", []))
        self.assertTrue(pi.usajobs_intern("Biologist", ["student", "public"]))
        self.assertFalse(pi.usajobs_intern("Director, Office of Mission IT", ["public"]))
        self.assertEqual(pi.COMPANIES["Exelixis"]["boards"][0][:3], ("exelixis", "wd1", "Exel"))


class AlsoSource(unittest.TestCase):
    """Genentech: careers.gene.com read after Workday, keeping only roles Workday doesn't list."""
    def test_only_roles_missing_from_workday_are_kept_and_marked(self):
        wd = [pi.Posting(company="Genentech", title="2027 Summer Intern - AI for Drug Discovery (AIDD)", req_id="202611-129550-1",
                         url="https://roche.wd3.myworkdayjobs.com/ROG-A2O-GENE/job/New-York/X_202611-129550-1")]
        site = [pi.Posting(company="Genentech", title="2027 Summer Intern - AI for Drug Discovery (AIDD)", req_id="202611-129550",
                           url="https://careers.gene.com/us/en/job/202611-129550/x", extra={"country": "United States of America"}),
                pi.Posting(company="Genentech", title="2027 Summer Intern - AI for Drug Discovery", req_id="202611-129909",
                           url="https://careers.gene.com/us/en/job/202611-129909/x", extra={"country": "United States of America"})]
        with mock.patch.dict(pi.SCRAPERS, {"phenom": lambda *a, **k: list(site)}):
            extra = pi.only_on_also(None, "Genentech", pi.COMPANIES["Genentech"], False, wd, True)
        self.assertEqual([p.req_id for p in extra], ["202611-129909"])
        self.assertIn("not on Genentech's Workday", extra[0].extra[pi.ONLY_ON_KEY])

    def test_a_failure_on_the_second_site_keeps_the_main_run(self):
        def boom(*a, **k):
            raise RuntimeError("site down")
        with mock.patch.dict(pi.SCRAPERS, {"phenom": boom}):
            self.assertEqual(pi.only_on_also(None, "Genentech", pi.COMPANIES["Genentech"], False, [], True), [])


class DecemberCompanies(unittest.TestCase):
    def test_config(self):
        self.assertEqual((pi.COMPANIES["Roche"]["platform"], pi.COMPANIES["Roche"]["base"], pi.COMPANIES["Roche"]["path"]),
                         ("phenom", "https://careers.roche.com", "/global/en"))
        self.assertEqual((pi.COMPANIES["Scale AI"]["platform"], pi.COMPANIES["Scale AI"]["token"]), ("greenhouse", "scaleai"))
        self.assertTrue(pi.is_internship("Machine Learning Research Intern (Summer 2027)"))
        self.assertFalse(pi.is_internship("US Policy and International Engagement Lead"))
