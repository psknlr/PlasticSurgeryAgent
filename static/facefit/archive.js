// A small uncompressed ZIP writer. JPEGs are already compressed. Array buffers
// are released between frames; no data URL or multipart upload is required.
const encoder = new TextEncoder();
const table = Uint32Array.from({length:256}, (_, i) => {
  for (let j=0;j<8;j++) i = (i >>> 1) ^ ((i & 1) ? 0xedb88320 : 0);
  return i;
});
const sha = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),
  v=>v.toString(16).padStart(2,"0")).join("");
export function crc32(bytes) {
  let v = -1;
  for (const b of bytes) v = (v >>> 8) ^ table[(v^b) & 255];
  return (v^-1) >>> 0;
}

export async function captureArchive(rows, recordedAt, progress=()=>{}) {
  const body=[], directory=[], frames=[];
  let start=0, size=0;
  async function add(name,blob) {
    const buffer = new Uint8Array(await blob.arrayBuffer());
    const bytes=buffer.length, filename=encoder.encode(name);
    const header=new DataView(new ArrayBuffer(30));
    header.setUint32(0,0x04034b50,true);
    header.setUint16(4,20,true);
    header.setUint16(6,0x800,true);
    header.setUint16(12,33,true); // 1980-01-01, deliberately no capture time in member metadata
    header.setUint32(14,crc32(buffer),true);
    header.setUint32(18,bytes,true); header.setUint32(22,bytes,true);
    header.setUint16(26,filename.length,true);
    const record=new DataView(new ArrayBuffer(46));
    record.setUint32(0,0x02014b50,true); record.setUint16(4,20,true);
    new Uint8Array(record.buffer).set(new Uint8Array(header.buffer,4),6);
    record.setUint32(42,start,true);
    directory.push(record,filename);
    body.push(header,filename,blob);
    start+=30+filename.length+bytes; size+=46+filename.length;
    return sha(buffer);
  }
  for(const row of rows) {
    if (!/^[a-z]+-[a-z0-9]+$/.test(row.id)) throw Error("机位编号无效");
    const file=row.id+".jpg";
    progress("正在核对并打包 "+(frames.length+1)+" / "+rows.length);
    const hash=await add(file,row.blob);
    frames.push({file,sha256:hash,bytes:row.blob.size,role:row.role,
      ...(row.role==="holdout"?{holdout_view:row.view}:{}),orientation:{yaw:row.yaw,pitch:row.pitch}});
  }
  const id=Array.from(crypto.getRandomValues(new Uint8Array(12)),v=>v.toString(16).padStart(2,"0")).join("");
  const manifest={
    schema:"plasticraft.capture/1", capture_id:"browser-"+id, protocol:"face-rings-v1",
    subject:{kind:"face",synthetic:false},
    consent:{scope:["reconstruction"],recorded_by:"browser-operator",recorded_at:recordedAt,
      statement:"Operator confirmed permission to acquire and reconstruct locally."},
    device:{width:rows[0].width,height:rows[0].height},
    kit:{scale_card:{type:"charuco",dictionary:"DICT_4X4_50",squares:[7,5],square_mm:15,marker_mm:11,margin_mm:10},
      check_bar:{type:"aruco-pair",dictionary:"DICT_4X4_50",ids:[40,41],marker_mm:20,centre_distance_mm:120,card_mm:[36,160]}},
    frames,
  };
  await add("manifest.json", new Blob([JSON.stringify(manifest,null,1)]));
  const end=new DataView(new ArrayBuffer(22));
  end.setUint32(0,0x06054b50,true);
  end.setUint16(8,frames.length+1,true); end.setUint16(10,frames.length+1,true);
  end.setUint32(12,size,true); end.setUint32(16,start,true);
  return new Blob([...body,...directory,end],{type:"application/zip"});
}
