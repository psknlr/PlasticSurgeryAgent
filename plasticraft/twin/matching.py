"""Feature matching for structure from motion: every pair of frames, in separate processes.

COLMAP would match the pairs on several threads of one process, and those threads share the BLAS built into the
pycolmap wheel: a single-threaded OpenBLAS whose scratch-buffer allocator takes no lock, so two matcher threads
that enter it at the same moment can be handed the same buffer. That is the likely cause of what the bench
showed in about one run in 25 on a busy machine: one frame's matches came out short (two of the 741 pairs lost
up to a third of theirs, all among that frame's first 4,096 features, the block its search goes to the BLAS
with), and the twin's vertices stood up to 1.2 mm from where every other run of the same capture put them.

Whatever passes between matcher threads, processes share no memory. The pairs are dealt out to child processes,
each with one matcher thread and its own copy of the feature database, and their results are gathered into the
main database. A pair's matches depend on its two frames alone (COLMAP builds each frame's search index from a
fixed seed, and verification draws its samples from one), so the result does not depend on the number of
processes: on the bench it is the same to the last bit with 1, 2, 3 and 4 of them, and the same as COLMAP's own
threads gave in the runs where they were not disturbed. Four processes take as long as four threads did, and
each holds about 200 MB.

This module does not import pycolmap; the children do.
"""
from __future__ import annotations

import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path

TABLES = ("matches", "two_view_geometries")
# What one child runs: the pairs listed in a file, matched on one thread and verified, in its own database.
CHILD = """
import sys
import pycolmap
database, pairs = sys.argv[1:3]
matching = pycolmap.FeatureMatchingOptions()
matching.num_threads = 1
pairing = pycolmap.ImportedPairingOptions()
pairing.match_list_path = pairs
verification = pycolmap.TwoViewGeometryOptions()
verification.ransac.random_seed = 0  # COLMAP's default seeds from the clock: the pairs would differ per run
pycolmap.match_image_pairs(database, matching_options=matching, pairing_options=pairing,
                           verification_options=verification, device=pycolmap.Device.cpu)
"""


def deal(names: list[str], hands: int) -> list[list[tuple[str, str]]]:
    """Every pair of ``names`` once, dealt in turn into at most ``hands`` lists of nearly equal length."""
    hands = max(1, hands)
    pairs = [(a, b) for i, a in enumerate(names) for b in names[i + 1:]]
    return [hand for hand in (pairs[k::hands] for k in range(hands)) if hand]


def gather(database: Path, parts: list[Path]) -> int:
    """Copy the matches and two-view geometries of every part into ``database``; the number of pairs it then holds."""
    con = sqlite3.connect(database)
    try:
        for part in parts:
            con.execute("ATTACH DATABASE ? AS part", (str(part),))
            for table in TABLES:
                con.execute(f"INSERT INTO main.{table} SELECT * FROM part.{table}")
            con.commit()
            con.execute("DETACH DATABASE part")
        return con.execute("SELECT COUNT(*) FROM matches").fetchone()[0]
    finally:
        con.close()


def match(database: Path, names: list[str], processes: int, command: list[str] | None = None) -> int:
    """Match and verify every pair of ``names``, the images whose features ``database`` holds, in up to
    ``processes`` processes. Matches already in the database are replaced. Returns the number of pairs written.

    ``command`` starts one child; it is given a database and a file of pairs (``name name`` on each line) as two
    further arguments. By default it is this interpreter running CHILD.

    The children work in a folder of their own beside the database, removed when they are done. A run that was
    killed leaves its folder behind; the next one removes it."""
    if any(len(name.split()) != 1 for name in names):
        raise ValueError("a frame name with white space cannot be listed for the matcher")
    command = command or [sys.executable or "python3", "-c", CHILD]
    hands = deal(names, processes)
    # One matcher thread in each child, and no thread teams inside it either: nothing there may call the BLAS twice
    # at once.
    env = dict(os.environ, OMP_NUM_THREADS="1")
    for stale in database.parent.glob(f"{database.stem}.matching-*"):
        shutil.rmtree(stale, ignore_errors=True)
    folder = Path(tempfile.mkdtemp(prefix=f"{database.stem}.matching-", dir=database.parent))
    files = [tuple(folder / f"{k}{suffix}" for suffix in (".db", ".txt", ".log")) for k in range(len(hands))]
    children: list[subprocess.Popen] = []
    try:
        main = sqlite3.connect(database)
        try:
            for table in TABLES:
                main.execute(f"DELETE FROM {table}")
            main.commit()
            for part, _, _ in files:               # copied by SQLite itself: whole, whatever its journal still holds
                copy = sqlite3.connect(part)
                try:
                    main.backup(copy)
                finally:
                    copy.close()
        finally:
            main.close()
        for hand, (part, pairs, log) in zip(hands, files):
            pairs.write_text("".join(f"{a} {b}\n" for a, b in hand))
            with log.open("wb") as out:
                children.append(subprocess.Popen([*command, str(part), str(pairs)], env=env, stdout=out,
                                                 stderr=subprocess.STDOUT))
        codes = [child.wait() for child in children]
        failed = [k for k, code in enumerate(codes) if code]
        if failed:
            code = codes[failed[0]]
            said = files[failed[0]][2].read_text(errors="replace").strip()
            how = f"exit status {code}" if code > 0 else f"killed by signal {-code}"
            # The cause on the first line, which is what a job's record keeps; then the end of what the child said.
            cause = said.splitlines()[-1].strip() if said else "no output"
            rest = f"\n{said[-2000:]}" if "\n" in said else ""
            raise RuntimeError(f"feature matching failed in {len(failed)} of {len(children)} processes ({how}): "
                               f"{cause}{rest}")
        written, dealt = gather(database, [part for part, _, _ in files]), sum(map(len, hands))
        if written != dealt:                       # a matcher that passed over a pair without saying so
            raise RuntimeError(f"feature matching returned {written} of {dealt} pairs")
        return written
    finally:
        for child in children:
            if child.poll() is None:
                child.kill()
                child.wait()
        shutil.rmtree(folder, ignore_errors=True)
