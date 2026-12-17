"""How many threads the heavy stages use.

The photometric refinement and the texture bake spend their time in native code that releases the interpreter, so
threads are enough there: no processes, no copies of the frames. Structure from motion extracts its features on
as many threads and matches them in as many processes (``matching`` says why threads will not do for that).

The twin is the same at any count: the work is split by frame, by block of vertices or by pair of frames, and
gathered in a fixed order. So a stage whose threads each need a great deal of memory may run fewer of them
(``fitting``) and lose only time.
"""
from __future__ import annotations

import os

ENV = "PLASTICRAFT_TWIN_THREADS"
MEMORY_SHARE = 0.5                                # of the memory this process may use, for one stage's threads
LIMITS = ("/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes")


def available(limit: int | None = None) -> int:
    """``PLASTICRAFT_TWIN_THREADS`` when it is set, else the cores this process may run on; at most ``limit``."""
    raw = os.environ.get(ENV, "").strip()
    if raw:
        if not raw.isdigit() or int(raw) < 1:
            raise ValueError(f"{ENV} must be a whole number of threads, 1 or more (got {raw!r})")
        n = int(raw)
    else:
        try:
            n = len(os.sched_getaffinity(0))
        except AttributeError:                    # not every platform reports an affinity mask
            n = os.cpu_count() or 1
    return max(1, min(n, limit) if limit else n)


def memory() -> int | None:
    """The memory this process may use, in bytes: the machine's, or its control group's limit where that is lower
    (a container). ``None`` where neither can be read."""
    found = []
    try:
        found.append(os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE"))
    except (AttributeError, ValueError, OSError):  # no such call, or no such name, on this platform
        pass
    for limit in LIMITS:
        try:
            with open(limit) as f:
                text = f.read().strip()
        except OSError:
            continue
        if text.isdigit():                        # "max" is no limit
            found.append(int(text))
    found = [n for n in found if n > 0]
    return min(found) if found else None


def fitting(count: int, each: float) -> int:
    """``count`` threads, or the fewer that fit when each needs ``each`` bytes: together they may take
    ``MEMORY_SHARE`` of the memory. One thread always runs. Unknown memory limits nothing."""
    total = memory()
    if total is None:
        return count
    return max(1, min(count, int(MEMORY_SHARE * total / each)))
