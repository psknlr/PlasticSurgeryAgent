// The inner loops of web/facefit/photometric.js in WebAssembly with SIMD. Every function here has a twin there in plain
// JavaScript, which runs where a browser has no SIMD; demo/js/kernel.test.mjs holds the two together.
//
//   clang --target=wasm32 -O3 -msimd128 -ffast-math -nostdlib -fno-builtin -Wl,--no-entry -Wl,--export-dynamic \
//     -Wl,--import-memory -Wl,--strip-all -o web/facefit/kernel.wasm tools/kernel/kernel.c
#include <stdint.h>
#include <wasm_simd128.h>
#define OUT __attribute__((visibility("default")))
extern unsigned char __heap_base;
OUT int heap(void) {return (int)&__heap_base;}

#define SIDE 7
#define ROW 8                    // a patch row and a lane of nothing
#define CELLS (SIDE*ROW)
#define WIDE 9
static float T[CELLS] __attribute__((aligned(16))),Ga[CELLS] __attribute__((aligned(16))),Gb[CELLS] __attribute__((aligned(16)));
static float I[CELLS] __attribute__((aligned(16))),wide[WIDE*12] __attribute__((aligned(16))),again[WIDE*12] __attribute__((aligned(16)));
static double answer[8];
static const float MASK[8] __attribute__((aligned(16)))={1,1,1,1,1,1,1,0};
OUT double *answers(void) {return answer;}
static inline float absf(float x) {return __builtin_fabsf(x);}

// Four bilinear samples at (x,y).
static inline v128_t four(const uint8_t *data,int width,v128_t x,v128_t y) {
  v128_t ix=wasm_i32x4_trunc_sat_f32x4(x),iy=wasm_i32x4_trunc_sat_f32x4(y);
  v128_t fx=wasm_f32x4_sub(x,wasm_f32x4_convert_i32x4(ix)),fy=wasm_f32x4_sub(y,wasm_f32x4_convert_i32x4(iy));
  v128_t k=wasm_i32x4_add(wasm_i32x4_mul(iy,wasm_i32x4_splat(width)),ix);
  const uint8_t *a=data+wasm_i32x4_extract_lane(k,0),*b=data+wasm_i32x4_extract_lane(k,1),*c=data+wasm_i32x4_extract_lane(k,2),*d=data+wasm_i32x4_extract_lane(k,3);
  v128_t t=wasm_i64x2_const(0,0),u=t;
  t=wasm_v128_load16_lane(a,t,0);t=wasm_v128_load16_lane(b,t,1);t=wasm_v128_load16_lane(c,t,2);t=wasm_v128_load16_lane(d,t,3);
  u=wasm_v128_load16_lane(a+width,u,0);u=wasm_v128_load16_lane(b+width,u,1);u=wasm_v128_load16_lane(c+width,u,2);u=wasm_v128_load16_lane(d+width,u,3);
  v128_t t16=wasm_u16x8_extend_low_u8x16(t),u16=wasm_u16x8_extend_low_u8x16(u);     // left right left right ...
  v128_t even=wasm_i32x4_splat(0xffff);
  v128_t tl=wasm_f32x4_convert_i32x4(wasm_v128_and(t16,even)),tr=wasm_f32x4_convert_i32x4(wasm_u32x4_shr(t16,16));
  v128_t ul=wasm_f32x4_convert_i32x4(wasm_v128_and(u16,even)),ur=wasm_f32x4_convert_i32x4(wasm_u32x4_shr(u16,16));
  v128_t top=wasm_f32x4_add(tl,wasm_f32x4_mul(fx,wasm_f32x4_sub(tr,tl))),low=wasm_f32x4_add(ul,wasm_f32x4_mul(fx,wasm_f32x4_sub(ur,ul)));
  return wasm_f32x4_add(top,wasm_f32x4_mul(fy,wasm_f32x4_sub(low,top)));
}
static inline int inside(int width,int height,int h,float x,float y,float ua,float ub,float va,float vb) {
  float reach=h*(absf(ua)+absf(ub))+1,tall=h*(absf(va)+absf(vb))+1;
  return x-reach>=0 && y-tall>=0 && x+reach<width-1 && y+tall<height-1;
}
static int patch(const uint8_t *data,int width,int height,float x,float y,float ua,float ub,float va,float vb,int side,int row,float *out) {
  int h=(side-1)/2;
  if(!inside(width,height,h,x,y,ua,ub,va,vb)) return 0;
  // The spare lanes repeat the row's last sample: nothing outside the picture is read.
  float last=side-1;
  for(int b=0;b<side;b++,out+=row) {
    float x0=x-h*ua+(b-h)*ub,y0=y-h*va+(b-h)*vb;
    v128_t X=wasm_f32x4_splat(x0),Y=wasm_f32x4_splat(y0),A=wasm_f32x4_splat(ua),B=wasm_f32x4_splat(va);
    v128_t step=wasm_f32x4_const(0,1,2,3),four4=wasm_f32x4_const(4,4,4,4),most=wasm_f32x4_splat(last);
    for(int a=0;a<row;a+=4) {
      v128_t s=wasm_f32x4_pmin(step,most);
      wasm_v128_store(out+a,four(data,width,wasm_f32x4_add(X,wasm_f32x4_mul(s,A)),wasm_f32x4_add(Y,wasm_f32x4_mul(s,B))));
      step=wasm_f32x4_add(step,four4);
    }
  }
  return 1;
}
static inline float across(v128_t v) {
  v=wasm_f32x4_add(v,wasm_i32x4_shuffle(v,v,2,3,0,1));v=wasm_f32x4_add(v,wasm_i32x4_shuffle(v,v,1,0,3,2));return wasm_f32x4_extract_lane(v,0);
}
static float normalise(float *v) {
  v128_t m=wasm_f32x4_const(0,0,0,0),mask0=wasm_v128_load(MASK),mask1=wasm_v128_load(MASK+4);
  for(int i=0;i<CELLS;i+=8) {
    m=wasm_f32x4_add(m,wasm_f32x4_add(wasm_v128_load(v+i),wasm_f32x4_mul(wasm_v128_load(v+i+4),mask1)));
  }
  v128_t mean=wasm_f32x4_splat(across(m)/(SIDE*SIDE)),s=wasm_f32x4_const(0,0,0,0);
  for(int i=0;i<CELLS;i+=8) {
    v128_t a=wasm_f32x4_sub(wasm_v128_load(v+i),mean),b=wasm_f32x4_mul(wasm_f32x4_sub(wasm_v128_load(v+i+4),mean),mask1);
    s=wasm_f32x4_add(s,wasm_f32x4_add(wasm_f32x4_mul(a,a),wasm_f32x4_mul(b,b)));
    wasm_v128_store(v+i,a);wasm_v128_store(v+i+4,b);
  }
  float size=__builtin_sqrtf(across(s));
  v128_t k=wasm_f32x4_splat(1/(size>0?size:1));
  for(int i=0;i<CELLS;i+=4) wasm_v128_store(v+i,wasm_f32x4_mul(wasm_v128_load(v+i),k));
  return size;
}

/** The reference patch: first with add=0, then each friend's with add=1, then finish() with how many there are. */
OUT int reference(const uint8_t *data,int width,int height,float u,float v,float ua,float ub,float va,float vb,int add) {
  if(!add) return patch(data,width,height,u,v,ua,ub,va,vb,WIDE,12,wide);
  if(!patch(data,width,height,u,v,ua,ub,va,vb,WIDE,12,again)) return 0;
  for(int i=0;i<WIDE*12;i+=4) wasm_v128_store(wide+i,wasm_f32x4_add(wasm_v128_load(wide+i),wasm_v128_load(again+i)));
  return 1;
}
OUT float finish(int n) {
  float f=1.f/n;
  for(int y=0;y<SIDE;y++) for(int x=0;x<ROW;x++) {
    const float *k=wide+(y+1)*12+x+1;int i=y*ROW+x;
    if(x==SIDE) {T[i]=Ga[i]=Gb[i]=0;continue;}
    T[i]=f*k[0];Ga[i]=f*(k[1]-k[-1])/2;Gb[i]=f*(k[12]-k[-12])/2;
  }
  float s=normalise(T);
  if(s<SIDE*1.2f) return 0;
  float ma=0,mb=0,ta=0,tb=0;
  for(int i=0;i<CELLS;i++) {ma+=Ga[i];mb+=Gb[i];ta+=Ga[i]*T[i];tb+=Gb[i]*T[i];}
  ma/=SIDE*SIDE;mb/=SIDE*SIDE;
  double h0=0,h1=0,h2=0;
  for(int i=0;i<CELLS;i++) {
    float on=(i&7)==7?0:1,a=Ga[i]=on*(Ga[i]-ma-ta*T[i])/s,b=Gb[i]=on*(Gb[i]-mb-tb*T[i])/s;
    h0+=a*a;h1+=a*b;h2+=b*b;
  }
  answer[0]=h0;answer[1]=h1;answer[2]=h2;
  return s;
}
/** Another view's patch against the reference: its contrast (below 0 when it leaves the picture), and in answers the
 * slopes along both directions and the squared difference. */
OUT float probe(const uint8_t *data,int width,int height,float u,float v,float ua,float ub,float va,float vb) {
  if(!patch(data,width,height,u,v,ua,ub,va,vb,SIDE,ROW,I)) return -1;
  float s=normalise(I);
  v128_t a=wasm_f32x4_const(0,0,0,0),b=a,e=a;
  for(int i=0;i<CELLS;i+=4) {
    v128_t r=wasm_f32x4_sub(wasm_v128_load(T+i),wasm_v128_load(I+i));
    a=wasm_f32x4_add(a,wasm_f32x4_mul(r,wasm_v128_load(Ga+i)));b=wasm_f32x4_add(b,wasm_f32x4_mul(r,wasm_v128_load(Gb+i)));
    e=wasm_f32x4_add(e,wasm_f32x4_mul(r,r));
  }
  answer[0]=across(a);answer[1]=across(b);answer[2]=across(e);
  return s;
}

static inline double both(v128_t v) {return wasm_f64x2_extract_lane(v,0)+wasm_f64x2_extract_lane(v,1);}
/** Solves A x = b in place, A symmetric and positive with its lower half given, row by row. 1, or 0 when A is not. */
OUT int cholesky(double *A,double *b,int n) {
  // Blocks of rows: the part left of a block by dot products four rows by two, the rest as usual.
  enum {B=48};
  for(int s=0;s<n;s+=B) {
    int e=s+B<n?s+B:n;
    for(int i=s;i<n;i++) {                       // row i against the columns s..e: what the columns before s take away
      double *r=A+(long)i*n;int to=i<e-1?i+1:e,j=s;
      for(;j+4<=to;j+=4) {
        const double *p=A+(long)j*n,*q=p+n,*t=q+n,*u=t+n;
        v128_t a=wasm_f64x2_const(0,0),c=a,d=a,f=a;int k=0;
        for(;k+2<=s;k+=2) {
          v128_t x=wasm_v128_load(r+k);
          a=wasm_f64x2_add(a,wasm_f64x2_mul(x,wasm_v128_load(p+k)));c=wasm_f64x2_add(c,wasm_f64x2_mul(x,wasm_v128_load(q+k)));
          d=wasm_f64x2_add(d,wasm_f64x2_mul(x,wasm_v128_load(t+k)));f=wasm_f64x2_add(f,wasm_f64x2_mul(x,wasm_v128_load(u+k)));
        }
        r[j]-=both(a);r[j+1]-=both(c);r[j+2]-=both(d);r[j+3]-=both(f);
      }
      for(;j<to;j++) {
        const double *p=A+(long)j*n;v128_t a=wasm_f64x2_const(0,0);
        for(int k=0;k+2<=s;k+=2) a=wasm_f64x2_add(a,wasm_f64x2_mul(wasm_v128_load(r+k),wasm_v128_load(p+k)));
        r[j]-=both(a);
      }
    }
    for(int j=s;j<e;j++) {
      double *p=A+(long)j*n,d=p[j];
      for(int k=s;k<j;k++) d-=p[k]*p[k];
      if(!(d>0)) return 0;
      p[j]=d=__builtin_sqrt(d);d=1/d;
      for(int i=j+1;i<n;i++) {
        double *r=A+(long)i*n,v=r[j];
        for(int k=s;k<j;k++) v-=r[k]*p[k];
        r[j]=v*d;
      }
    }
  }
  for(int i=0;i<n;i++) {double *r=A+(long)i*n,v=b[i];for(int k=0;k<i;k++) v-=r[k]*b[k];b[i]=v/r[i];}
  for(int i=n-1;i>=0;i--) {double *r=A+(long)i*n,v=b[i]/=r[i];for(int k=0;k<i;k++) b[k]-=r[k]*v;}
  return 1;
}

/** One point taken out of the cameras' equations: E holds count blocks of 6 x 3, C the same times the point's inverse,
 * which[] the camera of each; S is N x N, its lower half used. */
OUT void eliminate(double *S,int N,const double *E,const double *C,const int32_t *which,int count) {
  for(int s=0;s<count;s++) {
    int A=6*which[s];
    for(int t=0;t<count;t++) {
      int B=6*which[t];
      if(B>A) continue;
      const double *k=E+18*t;
      for(int r=0;r<6;r++) {
        const double *c=C+18*s+3*r;double *row=S+(long)(A+r)*N+B;
        v128_t a=wasm_f64x2_splat(c[0]),b=wasm_f64x2_splat(c[1]),d=wasm_f64x2_splat(c[2]);
        for(int q=0;q<6;q+=2) {
          const double *x=k+3*q;                 // x0 x1 x2 | x3 x4 x5
          v128_t p0=wasm_f64x2_make(x[0],x[3]),p1=wasm_f64x2_make(x[1],x[4]),p2=wasm_f64x2_make(x[2],x[5]);
          v128_t v=wasm_f64x2_add(wasm_f64x2_add(wasm_f64x2_mul(a,p0),wasm_f64x2_mul(b,p1)),wasm_f64x2_mul(d,p2));
          wasm_v128_store(row+q,wasm_f64x2_sub(wasm_v128_load(row+q),v));
        }
      }
    }
  }
}

static inline int up(double x) {int i=(int)x;return i<x?i+1:i;}
static inline int down(double x) {int i=(int)x;return i>x?i-1:i;}
static inline double least(double a,double b,double c) {double m=a<b?a:b;return m<c?m:c;}
static inline double most(double a,double b,double c) {double m=a>b?a:b;return m>c?m:c;}
/** Nearest depth of the triangles on a Z x Z grid: xs, ys grid positions, ds depths. */
static void raster(float *depth,int Z,const double *xs,const double *ys,const double *ds,const uint32_t *tri,int n) {
  for(int i=0;i<Z*Z;i++) depth[i]=1e30f;
  for(int q=0;q<n;q+=3) {
    int i=tri[q],j=tri[q+1],k=tri[q+2];
    double ax=xs[i],ay=ys[i],ux=xs[j]-ax,uy=ys[j]-ay,vx=xs[k]-ax,vy=ys[k]-ay,det=ux*vy-vx*uy;
    if(det<1e-9 && det>-1e-9) continue;
    int x0=up(least(ax,xs[j],xs[k])),x1=down(most(ax,xs[j],xs[k])),y0=up(least(ay,ys[j],ys[k])),y1=down(most(ay,ys[j],ys[k]));
    double f=1/det,du=ds[j]-ds[i],dv=ds[k]-ds[i];
    for(int y=y0;y<=y1;y++) for(int x=x0;x<=x1;x++) {
      double u=((x-ax)*vy-(y-ay)*vx)*f,v=((y-ay)*ux-(x-ax)*uy)*f;
      if(u<0 || v<0 || u+v>1) continue;
      float d=ds[i]+u*du+v*dv;
      if(d<depth[y*Z+x]) depth[y*Z+x]=d;
    }
  }
}

/** Which of n vertices a view sees: its cosine to each, 0 for those turned away or behind the surface. camera: R (9),
 * T (3), f and the centre (3). grid: room for Z x Z floats, at: for 3 n doubles. */
OUT void see(const double *p,const double *normal,int n,const uint32_t *tri,int corners,const double *camera,float *grid,int Z,double *at,float *cosine) {
  const double *R=camera,*t=camera+9,*c=camera+13,f=camera[12];
  double l=1e300,r=-1e300,b=1e300,h=-1e300,*xs=at,*ys=at+n,*ds=at+2*n;
  for(int i=0;i<n;i++) {
    double x=p[3*i],y=p[3*i+1],z=p[3*i+2],d=t[2]-R[6]*x-R[7]*y-R[8]*z,g=f/d;
    double u=xs[i]=g*(R[0]*x+R[1]*y+R[2]*z+t[0]),v=ys[i]=g*(R[3]*x+R[4]*y+R[5]*z+t[1]);ds[i]=d;
    if(u<l) l=u;
    if(u>r) r=u;
    if(v<b) b=v;
    if(v>h) h=v;
  }
  double s=(Z-3)/(r-l>h-b?r-l:h-b);
  for(int i=0;i<n;i++) {xs[i]=(xs[i]-l)*s+1;ys[i]=(ys[i]-b)*s+1;}
  raster(grid,Z,xs,ys,ds,tri,corners);
  for(int i=0;i<n;i++) {
    double x=c[0]-p[3*i],y=c[1]-p[3*i+1],z=c[2]-p[3*i+2];
    double a=(x*normal[3*i]+y*normal[3*i+1]+z*normal[3*i+2])/__builtin_sqrt(x*x+y*y+z*z);
    cosine[i]=a>.15 && ds[i]<=grid[(int)(ys[i]+.5)*Z+(int)(xs[i]+.5)]+.18+.12*__builtin_sqrt(1-a*a)/a ? a : 0;
  }
}

/** Grey of an RGBA picture, then each level half the last: three greys one behind the other in out. */
OUT void greys(const uint8_t *rgba,int w,int h,uint8_t *out) {
  for(int i=0,k=0;i<w*h;i++,k+=4) out[i]=(77*rgba[k]+150*rgba[k+1]+29*rgba[k+2]+128)>>8;
  for(int level=0;level<2;level++) {
    int W=w>>1,H=h>>1;uint8_t *to=out+w*h;
    for(int y=0;y<H;y++) for(int x=0;x<W;x++) {const uint8_t *a=out+2*y*w+2*x;to[y*W+x]=(a[0]+a[1]+a[w]+a[w+1]+2)>>2;}
    out=to;w=W;h=H;
  }
}
/** Each pixel less the mean of the (2r+1) squared round it, times gain, about 128. sums: w ints. */
OUT void detail(const uint8_t *in,int w,int h,int r,float gain,uint8_t *out,int32_t *sums) {
  int rows=0;
  for(int x=0;x<w;x++) sums[x]=0;
  for(int y=-r;y<h;y++) {
    int add=y+r,drop=y-r-1;
    if(add<h) {rows++;const uint8_t *a=in+add*w;for(int x=0;x<w;x++) sums[x]+=a[x];}
    if(drop>=0) {rows--;const uint8_t *a=in+drop*w;for(int x=0;x<w;x++) sums[x]-=a[x];}
    if(y<0) continue;
    int s=0,n=0;const uint8_t *a=in+y*w;uint8_t *o=out+y*w;
    for(int x=0;x<r && x<w;x++) {s+=sums[x];n++;}
    float f=0;int before=-1;
    for(int x=0;x<w;x++) {
      if(x+r<w) {s+=sums[x+r];n++;}
      if(x-r-1>=0) {s-=sums[x-r-1];n--;}
      if(n!=before) {f=1.f/(n*rows);before=n;}
      float v=128+gain*(a[x]-s*f);
      o[x]=v<0?0:v>255?255:v+.5f;
    }
  }
}

/** A (n x n, upper half) += g J J', b += g e J, for one row J of n floats. */
OUT void gather(double *A,double *b,const float *J,int n,double g,double e) {
  for(int k=0;k<n;k++) {
    double f=g*J[k],*row=A+(long)k*n;
    b[k]+=f*e;
    for(int m=k;m<n;m++) row[m]+=f*J[m];
  }
}
