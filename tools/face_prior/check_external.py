"""Local-only geometry stress test. The only persisted output is aggregate metrics.

Use the neutral meshes of the AST-Face public tier. No surface, individual
identifier or coefficient is returned. This process has no training step.
"""
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile
import json
import os
import sys
import subprocess
from train import vertices, register, HERE, sha

def main():
    path=Path(sys.argv[1])
    output=Path(sys.argv[2])
    if sha(path) != "b6b10aa3bd1563dca81188cb4125c67eae912112a0c2ba65200e75c7acdb6a9a":
        raise ValueError("Use the verified original public archive")
    with ZipFile(path) as archive, TemporaryDirectory() as tmp:
        cases=[]
        for name in sorted(archive.namelist()):
            if not name.endswith('_au0.obj') or 'Standardized Meshes/' not in name:
                continue
            raw=archive.read(name)
            p,_,_=register(vertices(raw),external=True)
            cases.append(dict(positions=p.round(6).tolist()))
        if not cases:
            raise ValueError("No neutral surfaces found")
        inputs=Path(tmp)/'surface_test.json'
        inputs.write_text(json.dumps(cases),encoding="utf-8")
        os.chmod(inputs,0o600)
        print(len(cases),"public neutral geometries; synthetic camera directions")
        subprocess.run(["node",str(HERE/"evaluate.mjs"),str(inputs),str(output)],check=True)
if __name__=="__main__":
    main()
