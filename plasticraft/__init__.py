"""PlastiCraft: a multimodal agent workflow for plastic and reconstructive surgery.

Research prototype. All bundled cases, people, images and passages are synthetic.
Nothing in this package establishes clinical accuracy or safety.

The core package uses only the Python standard library (3.10+). Optional extras:
``fastapi``/``uvicorn`` for the REST API and web workspace, ``jsonschema`` for the
contract checks, ``anthropic`` for the Claude planner/narrator, ``numpy`` to speed up
the digital-twin solver.
"""

__version__ = "1.0.0"

PRODUCT = "PlastiCraft"
DISCLAIMER = (
    "Research prototype using synthetic data. Not a medical device; outputs require "
    "clinician review and establish no clinical accuracy or safety."
)
