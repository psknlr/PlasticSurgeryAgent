"""Demo kit entry point (design p26): ``cd demo; python3 -B engine.py --all``.

Thin shim over ``plasticraft.engine`` so the kit runs from a fresh checkout without installing the package.
"""

import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from plasticraft.engine import main  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(main())
