// Little memory: pictures kept small, let go as soon as nothing reads them, and fewer of them where there is no room for all.
import assert from "node:assert/strict";
import test from "node:test";
import {pack,unpack,halfColour} from "../../web/facefit/compact.js";
import {pyramid} from "../../web/facefit/photometric.js";

const picture=(w,h,at)=>{const data=new Uint8ClampedArray(4*w*h);for(let y=0,i=0;y<h;y++) for(let x=0;x<w;x++,i+=4) {data.set(at(x,y),i);data[i+3]=255;}return {data,width:w,height:h,x0:3,y0:5,scale:.5};};
test("a picture kept small is matched as it would be otherwise, and holds no second copy of its colours",()=>{
  const full=picture(120,97,(x,y)=>[150+40*Math.sin(x/5),110+30*Math.cos(y/7),90+20*Math.sin((x+y)/6)]), small=pack(full);
  const a=pyramid(full), b=pyramid(small);
  for(let k=0;k<3;k++) {
    assert.deepEqual([b[k].width,b[k].height,b[k].scale,b[k].x0],[a[k].width,a[k].height,a[k].scale,a[k].x0]);
    assert.ok(a[k].data.every((v,i)=>Math.abs(v-b[k].data[i])<=4),"level "+k);
  }
  const {color}=b;assert.deepEqual([color.width,color.height,color.scale],[60,48,.25]);
  assert.ok(a.color.data.every((v,i)=>Math.abs(v-color.data[i])<=3));
  assert.ok(!Object.keys(b).includes("color"),"read when asked for");
  const back=unpack(small);assert.equal(back.data.length,full.data.length);assert.deepEqual(halfColour(small).data,color.data);
});
