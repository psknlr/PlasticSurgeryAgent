// levels.mjs CAGE.json OUT.json : the page's own subdivision of the canonical face, for build.py. CAGE holds the 468
// registered points; OUT gets each level's stencils and triangles and the points of level 3.
import {readFileSync,writeFileSync} from "node:fs";
import {hierarchy,flat,refineTo} from "../../web/facefit/surface.js";
import {interpolating} from "../../web/facefit/fit_geometry.js";
const read=p=>JSON.parse(readFileSync(p,"utf8"));
const model=read(new URL("../../plasticraft/twin/data/canonical_face.json",import.meta.url)), levels=hierarchy(model.triangles);
const cage=interpolating({...model,positions:read(process.argv[2])}).positions;
writeFileSync(process.argv[3],JSON.stringify({n:levels.map(l=>l.n),
  steps:levels.slice(1).map(({smooth:s})=>({start:[...s.start],index:[...s.index],weight:[...s.weight]})),
  triangles:[...levels[3].triangles],points:[...refineTo(levels,flat(cage),0,3)]}));
