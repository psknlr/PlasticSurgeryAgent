"""The engineering kit stays consistent: design documents, figures and the scenario engine."""

import os
import re
import unittest
import xml.etree.ElementTree as ET

import _kit as k
from plasticraft.domain import ROUTES
from plasticraft.scenarios import SCENARIOS, run_scenario
from plasticraft.tools.registry import build_registry


def read(*parts):
    with open(os.path.join(k.ROOT, *parts), encoding="utf-8") as fh:
        return fh.read()


class KitTests(unittest.TestCase):
    def test_design_documents_match_the_system(self):
        pathways = read("design", "pathways.md")
        tools = build_registry(run_self_tests=False).names()
        missing = [t for t in tools if f"`{t}`" not in pathways]
        self.assertEqual(missing, [], "every registered tool is documented with its stop conditions")
        for route in ROUTES:
            self.assertIn(f"## {route} · ", pathways)
        self.assertEqual(len(re.findall(r"^### IT-\d\d ", read("design", "integration_tests.md"), re.M)), 30)
        self.assertEqual(len(re.findall(r"^### \d+\. ", read("design", "candidate_projects.md"), re.M)), 43)
        roles = read("design", "roles.md")
        for role in ("Intake and quality checks", "Specialists R1–R7", "Evidence retrieval", "Independent reviewer",
                     "Report writer", "Policy service"):
            self.assertIn(role, roles)

    def test_figures_are_editable_svg(self):
        for name in ("architecture", "agent_loop", "retrieval"):
            with self.subTest(figure=name):
                root = ET.fromstring(read("figures", f"{name}.svg"))
                self.assertTrue(root.tag.endswith("svg"))
                self.assertTrue(root.findall(".//{http://www.w3.org/2000/svg}text"), "text stays editable")

    def test_engine_scenarios_cover_the_design_controls(self):
        self.assertGreaterEqual(len(SCENARIOS), 12)
        for name in ("risk_preview", "duplicate_approval"):
            with self.subTest(scenario=name):
                result = run_scenario(name)
                self.assertTrue(result["ok"], [c for c in result["checks"] if not c["ok"]])


if __name__ == "__main__":
    unittest.main()
