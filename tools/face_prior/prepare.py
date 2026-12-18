"""Portable, geometry-only features for training. The saved NPZ needs no pickle."""
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
import argparse
import json
import numpy as np
from train import F, HERE, TEST, one, sha, safe

def prepare(entry):
    path,expected=entry
    if sha(path)!=expected:
        raise ValueError('Archive digest mismatch')
    p,edits,_,_=one(path)
    rows=[]
    for key in ('',*sorted(edits)):
        raw=edits.get(key,np.zeros_like(p))
        points=safe(p+raw)
        rows.append((path.stem,key or 'neutral',points,raw,float(abs(p+raw-points).max())))
    return rows

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('root',type=Path)
    parser.add_argument('output',type=Path)
    parser.add_argument('--jobs',type=int,default=1,choices=range(1,9))
    args=parser.parse_args()
    files=json.loads((HERE/'archives.json').read_text())
    entries=[(args.root/f.split('-')[0]/'morphed-3D'/f,d) for f,d in files.items()]
    with ProcessPoolExecutor(max_workers=args.jobs) as pool:
        rows=[r for group in pool.map(prepare,entries) for r in group]
    ids,edits,points,delta,safe_difference=map(np.asarray,zip(*rows))
    mask=np.array([i in TEST for i in ids])
    assert len(ids)==951 and mask.sum()==192 and points.shape==(951,468,3)
    assert np.isfinite(points).all() and np.isfinite(delta).all()
    assert set(ids[mask]).isdisjoint(ids[~mask])
    np.savez_compressed(args.output,positions=points.astype('<f4'),raw_displacements=delta.astype('<f4'),
                        faces=F.astype('<i4'),group=ids,variant=edits,holdout=mask,
                        max_safety_adjustment=safe_difference.astype('<f4'))
    print('Rows',len(ids),'holdout',mask.sum(),'orientation correction',sum(safe_difference>1e-7))
if __name__=='__main__':
    main()
