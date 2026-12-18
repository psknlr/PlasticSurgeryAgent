"""Fit a statistical face model using only pinned Apache-2.0 synthetic archives.

Use archive-internal neutral meshes. No feature JSON, photos, measurements,
clinical files or AST-Face data are read by this training path.
"""
from pathlib import Path
import argparse
import hashlib
import json
import re
import zipfile
import numpy as np
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
CANONICAL = ROOT / "plasticraft/twin/data/canonical_face.json"
MODEL = json.loads(CANONICAL.read_text(encoding="utf-8"))
BASE = np.array(MODEL["positions"], float)
F = np.array(MODEL["triangles"], int)
N = len(BASE)
E = np.eye(N)
A = np.zeros((N, N))
for a, b, c in F:
    A[a,b] = A[b,a] = A[b,c] = A[c,b] = A[c,a] = A[a,c] = 1
L = E - A / A.sum(1, keepdims=True)
Q = L.T @ L
TEST = {"female-29", "female-40", "male-32", "male-39"}
CONTROL = {
    "WideNose": ("鼻翼展宽", 0.46), "Hump": ("鼻背隆起", 0.80),
    "DroopingTip": ("鼻尖下移", 0.34), "Narrow": ("面宽收窄", 0.94),
    "Wide": ("面宽增加", 0.94), "Long": ("下脸拉长", 0.64),
}
# Displacements are fitted per class and normalized by the nominal source amplitude.
RATIOS = {"":1., "05":.5, "15":1.5}
def category(role):
    family, _, level = role.partition("-")
    if family in ("Wide", "Narrow"):
        return family, {"75":.75, "10":1., "125":1.25, "15":1.5}[level]
    if family in ("Long","Short"):
        return family, int(level)/15
    return family, RATIOS[level]

def sha(path):
    dig = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda:stream.read(1048576), b''):
            dig.update(block)
    return dig.hexdigest()

def vertices(data):
    m = re.findall(rb'^v[ \t]+([^\n]+)',data,re.M)
    v = np.fromstring(b' '.join(m), sep=' ').reshape(-1,3)
    if len(v)!=len(m) or len(v)<N or not np.isfinite(v).all():
        raise ValueError("Invalid surface")
    return v

def normal(p):
    a,b,c=p[F.T]
    out=np.zeros_like(p)
    normals=np.cross(b-a,c-a)
    for col in F.T:
        np.add.at(out,col,normals)
    return out / np.maximum(1.e-10,np.linalg.norm(out,axis=1,keepdims=True))

def safe(p, base=BASE):
    def vec(v):
        a,b,c=v[F.T]
        return np.cross(b-a,c-a)
    src=vec(base)
    d=p-base
    for _ in range(28):
        bad=np.sum(src*vec(base+d),axis=1)<.25*np.sum(src**2,axis=1)
        if not np.any(bad):
            return base+d
        d[np.unique(F[bad])]*=.76
    raise ValueError("Registration folded")

def register(v, external=False):
    """Surface-only approximation to a 468-vertex control mesh.

    Coarse nose initialization, trimmed rigid point-to-plane ICP, then
    Laplacian-regularized normal offsets. No template is learned on test data.
    Input is assumed to be head-up with +Z pointing out of the face.
    """
    scale = (14.5 if external else 17.) / np.ptp(np.percentile(v[:,0],[1,99]))
    tip=v[v[:,2].argmax()]
    u=(v-tip)*scale + BASE[1]
    rot=E3=np.eye(3)
    R=normal(BASE)
    central=(BASE[:,2]>1)&(BASE[:,1]>-8.4)
    for _ in range(10):
        dst,idx=cKDTree(u).query(BASE,k=5)
        t=u[idx].mean(axis=1)
        res=((BASE-t)*R).sum(1)
        weight=central/(1+(dst[:,0]/1.2)**2)
        mat=np.c_[np.cross(t,R),R]
        step=np.linalg.solve(mat.T @ (mat*weight[:,None])+np.diag([20,20,20,4,4,4]),mat.T@(res*weight))
        update=Rotation.from_rotvec(step[:3]).as_matrix().T
        rot=rot@update
        u=u@update+step[3:]
    if not np.allclose(rot.T@rot,E3,atol=1.e-5):
        raise ValueError("Bad rotation")
    tree=cKDTree(u)
    p=BASE.copy()
    for k,lam in [(12,8.),(10,4.),(8,2.),(6,1.5),(5,1.)]:
        dist,idx=tree.query(p,k=k)
        weight=np.exp(-np.minimum((dist**2-dist[:,0:1]**2)/.13,80))
        w=weight/weight.sum(1,keepdims=True)
        center=(u[idx]*w[:,:,None]).sum(1)
        r=normal(p)
        # Favor the local surface normal instead of snapping onto individual vertices.
        shift=np.sum((center-p)*r,axis=1,keepdims=True)*r
        target=p-BASE+.84*shift+.16*(center-p)
        conf=1/(1+(dist[:,0]/1.12)**2)
        conf*=np.where(BASE[:,2]<-.15,.24,1.)
        d=np.linalg.solve(np.diag(conf+.08)+lam*Q,conf[:,None]*target)
        d*=np.minimum(1,1.45/(np.linalg.norm(d,axis=1,keepdims=True)+1.e-8))
        p=safe(BASE+d)
    # Local interpolation weights transfer only matched per-vertex displacements.
    dist,idx=tree.query(p,k=8)
    w=np.exp(-np.minimum((dist**2-dist[:,0:1]**2)/.135,80))
    w=w/w.sum(1,keepdims=True)
    return p, (idx,w,scale,rot), float(np.median(dist[:,0]))

def one(path):
    stem=path.stem
    with zipfile.ZipFile(path) as z:
        names=sorted(i for i in z.namelist() if '/' not in i and i.lower().endswith('.obj'))
        assert len(names)==48 and stem+'.obj' in names
        raw=z.read(stem+'.obj')
        v=vertices(raw)
        def topology(data):
            return hashlib.sha256(b' '.join(re.findall(rb'^f (.*)$',data,re.M))).digest()
        # File hashes lock the exact upstream vertex order; also check face indices.
        def faces(data):
            return re.findall(rb'(?:^f | )([0-9]+)/[0-9]+/[0-9]+',data,re.M)
        p,(idx,w,scale,rot),err=register(v)
        ref=topology(raw)
        mapped={}
        seen=set()
        for name in names:
            if name==stem+'.obj':
                continue
            role=name[len(stem)+1:-4]
            data=z.read(name)
            a=vertices(data)
            if a.shape!=v.shape or (ref!=topology(data) and faces(data)!=faces(raw)):
                raise ValueError("Inconsistent local topology "+name)
            # In male-47 nine 1.5x files duplicate the unit version.
            key=np.round(a,5).astype('<f4').tobytes()
            if key in seen:
                raise ValueError("Unreviewed duplicate "+name)
            if stem=='male-47' and role.endswith('-15') and role.split('-')[0] not in ('Wide','Narrow','Short','Long'):
                refname=name[:-7]+'.obj'
                if not np.allclose(a,vertices(z.read(refname)),atol=1.e-5,rtol=0):
                    raise ValueError("Unexpected male-47 magnitude")
                continue
            seen.add(key)
            mapped[role]=(((a-v)[idx]*w[:,:,None]).sum(1)*scale) @ rot
        return p,mapped,err,scale

def vec(arr):
    return np.round(arr.ravel(),6).tolist()

def pca(arr,n):
    x=arr.reshape(len(arr),-1)
    center=x.mean(0)
    _,sig,vt=np.linalg.svd(x-center,full_matrices=False)
    for v in vt:
        if v[np.argmax(abs(v))]<0:
            v*=-1
    modes=vt[:n]*sig[:n,None]/np.sqrt(len(x)-1)
    return center.reshape(N,3),modes, float(np.sum(sig[:n]**2)/np.sum(sig**2))

def train(data, output, results):
    records=[]
    for archive,digest in json.loads((HERE/'archives.json').read_text()).items():
        path=data/archive.split('-')[0]/'morphed-3D'/archive
        if sha(path)!=digest:
            raise ValueError("Unexpected input "+archive)
        p,d,err,scale=one(path)
        records.append([path.stem,p,d,err,scale])
        print(path.stem,len(d),round(err,4),flush=True)
    train=[r for r in records if r[0] not in TEST]
    held=[r for r in records if r[0] in TEST]
    assert len(held)==4 and len(train)==16
    # Equal weight per identity. A multi-output least squares model per family.
    families={}
    for _,_,morphs,_,_ in train:
        sums={}
        for role,delta in morphs.items():
            family,x=category(role)
            sq,xy=sums.get(family,(0,0))
            sums[family]=(sq+x*x,xy+x*delta)
        for key,(sq,xy) in sums.items():
            families.setdefault(key,[]).append(xy/sq)
    fields={k:np.mean(vals,axis=0) for k,vals in sorted(families.items())}
    mu,pcs,explained=pca(np.stack([r[1] for r in train]),10)
    # The free latent modes model neutral identity. Separate conditional fields
    # keep 47 synthetic edits of one person out of the identity covariance.
    model={'schema':'plasticraft.synthetic-shape.v1','vertices':N,'metric':False,
           'templateSHA256':sha(CANONICAL),'identityCount':len(train),'explainedVariance':explained,
           'trainingVariants':sum(len(r[2]) for r in train),'mean':vec(mu),
           'basis':[vec(b) for b in pcs],
           'directions':{k:vec(v) for k,v in fields.items()},
           'controls':[dict(id=k,label=label,gain=gain) for k,(label,gain) in CONTROL.items()]}
    output.parent.mkdir(parents=True,exist_ok=True)
    output.write_text(json.dumps(model,ensure_ascii=False,separators=(',',':'),allow_nan=False)+'\n',encoding='utf-8')
    results.mkdir(exist_ok=True,parents=True)
    errors={k:[] for k in fields}
    test=[]
    for ident,p,d,err,scale in held:
        for role,obs in d.items():
            family,x=category(role)
            pred=fields[family]*x
            errors[family].append([float((obs**2).sum()),float(((pred-obs)**2).sum())])
        for op in ('',*sorted(d)):
            test.append({'id':ident,'morph':op or 'neutral','positions':np.round(safe(p+d.get(op,0)),6).tolist()})
    stats={}
    for k,vals in errors.items():
        before,after=np.sum(vals,axis=0)
        stats[k]={'n':len(vals),'zeroRMS':np.sqrt(before/(len(vals)*N)),'fieldRMS':np.sqrt(after/(len(vals)*N))}
    report={'training':[r[0] for r in train],'holdout':[r[0] for r in held],
            'trainingUniqueMeshes':len(train)+model['trainingVariants'],
            'testUniqueMeshes':len(held)+sum(len(r[2]) for r in held),
            'registration':{r[0]:dict(medianNearestVertex=r[3],scale=r[4]) for r in records},
            'amplitudeRegression':stats,'basisVariance':explained,'modelSHA256':sha(output)}
    (results/'test.json').write_text(json.dumps(test),encoding='utf-8')
    (results/'training.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    print('model',sha(output),explained,model['trainingVariants'])

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('data',type=Path,help='Root of the synthetic male and female trees')
    parser.add_argument('--output',type=Path,default=ROOT/'web/facefit/shape_prior.json')
    parser.add_argument('--results',type=Path,default=ROOT/'var/face-prior')
    a=parser.parse_args()
    train(a.data,a.output,a.results)
