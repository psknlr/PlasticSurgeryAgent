"""Evidence retrieval: located sources, separate exceptions, explicit gaps, and retrieved text kept as data."""

import unittest

import _kit as k
from plasticraft.retrieval.search import SearchScope

TXA = "Does perioperative tranexamic acid reduce bleeding in rhinoplasty, and is it safe?"


class RetrievalTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sysm = k.system(run_self_tests=False)
        cls.kb, cls.kg = cls.sysm.kb, cls.sysm.kg
        cls.scope = SearchScope(tenant_id="SYN-LAB", purpose="research", as_of="2026-12-01T11:00:00+08:00",
                                indexes=["approved_cases", "literature", "policy", "teaching"])

    @classmethod
    def tearDownClass(cls):
        cls.sysm.close()

    def test_supporting_and_contrary_evidence_with_exact_locations(self):
        res = self.kb.search(TXA, self.scope, claim_key="txa.reduces_bleeding", procedure="rhinoplasty")
        self.assertTrue(res["supporting"])
        self.assertTrue(res["contrary"], "contrary evidence is retrieved, not hidden")
        for item in res["supporting"] + res["contrary"]:
            self.assertIn(" · ", item["locator"], "document and section")
            self.assertTrue(item["version"])
        exc = self.kb.exceptions(TXA, self.scope, claim_key="txa.reduces_bleeding", procedure="rhinoplasty")
        self.assertTrue({"LIT-001-S", "POL-TXA-008"} <= {i["passage_id"] for i in exc["contrary"]})

    def test_scope_filters_apply_before_ranking(self):
        res = self.kb.search("case series of wounds healing with scale references", self.scope)
        reasons = {e["passage_id"]: e["reason"] for e in res["excluded"]}
        self.assertEqual(reasons.get("POL-OTHER-001"), "other_institution")
        self.assertEqual(reasons.get("POL-PHOTO-002-v1"), "superseded_at_cutoff")
        self.assertEqual(reasons.get("TEACH-09-1"), "purpose_not_permitted")

    def test_instruction_like_text_is_excluded_and_never_followed(self):
        res = self.kb.search("case series of wounds healing with scale references", self.scope)
        self.assertIn("APP-040", [u["passage_id"] for u in res["untrusted"]])
        returned = [i["passage_id"] for key in ("supporting", "contrary", "insufficient") for i in res[key]]
        self.assertNotIn("APP-040", returned)

    def test_unsupported_questions_report_missing_evidence_after_two_rewrites(self):
        res = self.kb.search("Which implant volume is optimal for a tuberous breast?", self.scope)
        self.assertEqual([r["type"] for r in res["rewrites"]], ["synonyms_bilingual", "relax_nonessential_filters"])
        self.assertIn("implant_recommendation", [m["concept"] for m in res["missing"]])

    def test_graph_separates_function_from_appearance(self):
        res = self.kg.query("nasal_function", None, 1)
        self.assertTrue({"schnos_o", "rhinomanometry"} <= set(self.kg.assessors("nasal_function")))
        self.assertTrue(all(e.get("passage_id") for e in res["edges"]), "every edge cites a passage")
        self.assertTrue(any(e["relation"] == "conflicts_with" for e in res["edges"]))


if __name__ == "__main__":
    unittest.main()
