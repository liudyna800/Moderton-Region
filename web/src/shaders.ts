import { SIGNAL_GLSL } from './signals';
import { GESTURES_GLSL } from './gestures';
import { CELL } from './protocol';
import { KERB, ROAD, ROUND } from './street';
/** World data shared by every 3D material. */
export const WORLD = `
uniform highp usampler2D u_cells;uniform sampler2D u_heights;uniform float u_n;
float vh(ivec2 p){return texelFetch(u_heights,clamp(p,ivec2(0),ivec2(int(u_n))),0).r;}
float ground(vec2 w){vec2 g=clamp(w/${CELL}.,vec2(0),vec2(u_n-.001));ivec2 i=ivec2(g);vec2 f=g-vec2(i);
 float a=vh(i),b=vh(i+ivec2(1,0)),c=vh(i+ivec2(0,1)),d=vh(i+1);
 return f.x>=f.y?a+(b-a)*f.x+(d-b)*f.y:a+(d-c)*f.x+(c-a)*f.y;}
uint street(ivec2 c){return texelFetch(u_cells,clamp(c,ivec2(0),ivec2(int(u_n)-1)),0).g;}
bool carriageway(uint f,vec2 q){vec2 a=abs(q);const float R=${ROAD};bool h=(f&(q.x>0.?2u:8u))!=0u,v=(f&(q.y>0.?4u:1u))!=0u;
 if(a.x<R&&a.y<R)return true;if(a.x<R)return v;if(a.y<R)return h;
 vec2 k=a-R-${ROUND};return h&&v&&k.x<0.&&k.y<0.&&length(k)>${ROUND};}
/** Height of the pavement over the terrain. */
float kerb(vec2 w){vec2 c=floor(w/${CELL}.);uint f=street(ivec2(c));return (f&16u)!=0u&&!carriageway(f,w-(c+.5)*${CELL}.)?${KERB}:0.;}
bool lampAt(ivec2 c,out vec2 p){uint f=street(c),a=f&15u;p=(vec2(c)+.5)*${CELL}.;if((f&48u)!=48u||a!=5u&&a!=10u)return false;
 int l=a==5u?c.y:c.x;if((l&1)!=0)return false;float s=(l&3)!=0?1.:-1.;if(a==5u)p.x+=s*2.4;else p.y+=s*2.4;return true;}
`;
export const NOISE = `
float h21(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float ns(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
 return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+1.),f.x),f.y);}
`;
/** Lighting: sun with shadows, sky ambient, explosion flashes, fog. */
export const LIGHT = `
uniform vec3 u_sunDir,u_sunCol,u_skyCol,u_groundCol,u_fogCol,u_eye;uniform float u_fog,u_night,u_time;
uniform mat4 u_shadowVP;uniform sampler2DShadow u_shadow;uniform float u_shadowOn;
uniform vec4 u_flash[6];
float shadow(vec3 p,vec3 n){if(u_shadowOn<.5)return 1.;
 vec4 q=u_shadowVP*vec4(p+n*.35,1.);vec3 s=q.xyz*.5+.5;
 float e=max(abs(q.x),abs(q.y));if(e>1.||s.z>1.)return 1.;
 float t=1./2048.,v=0.;s.z-=.0006;
 for(int k=0;k<4;k++)v+=texture(u_shadow,vec3(s.xy+vec2(float(k&1)-.5,float(k>>1)-.5)*t*1.6,s.z));
 return mix(v*.25,1.,smoothstep(.85,1.,e));}
vec3 lit(vec3 alb,vec3 p,vec3 n,float ao){
 float d=max(dot(n,u_sunDir),0.);
 vec3 l=u_sunCol*d*(d>0.?shadow(p,n):0.)+mix(u_groundCol,u_skyCol,n.y*.5+.5)*ao;
 for(int k=0;k<6;k++){vec3 v=u_flash[k].xyz-p;float r=u_flash[k].w;if(r>0.){float q=dot(v,v);l+=vec3(1.,.55,.22)*max(dot(n,normalize(v))*.6+.4,0.)*r*r/(q+r*2.);}}
 return alb*l;}
uniform vec4 u_wave[4];
vec3 finish(vec3 c,vec3 p){for(int i=0;i<4;i++)if(u_wave[i].w>0.){float r=u_wave[i].w,g=(r-length(p-u_wave[i].xyz))/(3.+r*.06);if(g>0.&&g<1.)c=mix(c,vec3(.75,.72,.66)*(u_skyCol+u_sunCol*.4),.6*(1.-g)*exp(-r*.007));}
 float d=length(p-u_eye);float f=1.-exp(-pow(d*u_fog,1.6));
 c=mix(c,u_fogCol,f);
 c=c*(1.+c*.12)/(1.+c*.55);return pow(c*1.32,vec3(1./2.2));}
`;

export const TERRAIN_VS = `
layout(location=0) in vec3 a_grid;
uniform mat4 u_vp;uniform vec2 u_origin;out vec3 v_p;out vec3 v_n;
${WORLD}
void main(){vec2 g=u_origin+a_grid.xy;ivec2 i=ivec2(g);
 float h=vh(i);
 v_n=normalize(vec3(vh(i-ivec2(1,0))-vh(i+ivec2(1,0)),${2 * CELL}.,vh(i-ivec2(0,1))-vh(i+ivec2(0,1))));
 v_p=vec3(g.x*${CELL}.,h-a_grid.z*14.,g.y*${CELL}.);gl_Position=u_vp*vec4(v_p,1.);}`;

export const TERRAIN_FS = `
in vec3 v_p;in vec3 v_n;out vec4 o;
uniform highp usampler2D u_city;uniform float u_politics;uniform vec3 u_country[64];
${WORLD}${NOISE}${LIGHT}
uvec4 cell(ivec2 c){return texelFetch(u_cells,clamp(c,ivec2(0),ivec2(int(u_n)-1)),0);}
vec3 kindCol(uint k,vec2 w,float big){
 float fine=h21(floor(w*3.))*.5+ns(w*1.7)*.5;
 vec3 g=mix(vec3(.13,.23,.055),vec3(.22,.31,.085),big);
 vec3 c=g;
 if(k==0u)c=vec3(.12,.13,.10);
 else if(k==1u)c=vec3(.36,.32,.21);
 else if(k==2u)c=mix(vec3(.55,.47,.30),vec3(.63,.55,.37),big);
 else if(k==4u)c=g*vec3(.62,.72,.6);
 else if(k==5u)c=mix(vec3(.23,.27,.10),vec3(.31,.29,.15),big);
 else if(k==6u)c=mix(vec3(.25,.24,.23),vec3(.36,.34,.31),ns(w*.35));
 else if(k==7u)c=vec3(.82,.86,.92);
 else if(k==8u)c=mix(vec3(.24,.22,.2),vec3(.42,.39,.35),h21(floor(w*1.4)));
 else if(k==9u)c=mix(vec3(.045,.04,.035),vec3(.14,.11,.08),big*fine);
 else if(k==10u){float r=smoothstep(.25,.6,abs(fract(w.x*.55)-.5)*2.);c=mix(vec3(.24,.16,.08),mix(vec3(.36,.38,.08),vec3(.55,.44,.13),big),r);}
 if(k==3u||k==4u)fine=mix(fine,h21(floor(w*vec2(26.,9.)))*.6+ns(w*7.)*.4,1.-smoothstep(.04,.12,fwidth(w.x)+fwidth(w.y)));
 return c*(.82+.36*fine);}
void main(){
 vec2 w=v_p.xz;if(v_n.y<.01)w-=v_n.xz*.02;ivec2 c=ivec2(floor(w/${CELL}.));uvec4 d=cell(c);uint f=d.g;if(v_n.y<.01&&(f&16u)==0u){c=ivec2(floor((w+v_n.xz*.04)/${CELL}.));d=cell(c);f=d.g;}
 // Only the water plane remains visible in a gap between raised decks.
 if((f&144u)==128u)discard;
 float dist=length(v_p-u_eye);vec3 n=normalize(v_n);
 float big=ns(w*.045)*.6+ns(w*.013)*.4;
 // Jittered lookup gives natural borders between surfaces.
 vec2 j=(vec2(ns(w*.31),ns(w*.31+37.))-.5)*7.;
 uvec4 e=cell(ivec2(floor((w+j)/${CELL}.)));
 uint k=(f&64u)!=0u||(e.g&80u)!=0u?d.r:e.r;
 vec3 alb=kindCol(k,w,big);
 float slope=1.-n.y;if(k>=3u&&k<=5u)alb=mix(alb,vec3(.30,.27,.22)*(.8+.4*ns(w*.6)),smoothstep(.12,.3,slope));
 vec3 glow=vec3(0);
 if((f&16u)!=0u){
  vec2 q=w-(vec2(c)+.5)*${CELL}.;vec2 a=abs(q);const float R=${ROAD};
  bool N=(f&1u)!=0u,E=(f&2u)!=0u,S=(f&4u)!=0u,W=(f&8u)!=0u;
  int arms=int(N)+int(E)+int(S)+int(W);float px=max(fwidth(w.x),fwidth(w.y));
  if(n.y<.3){float l=abs(v_n.x)>.5?w.y:w.x;alb=vec3(.42,.41,.39)*(.85+.25*ns(w*5.))*(px<.05?mix(.6,1.,smoothstep(.0,.012,min(fract(l),1.-fract(l)))):1.);}
  else if(carriageway(f,q)){
   // Asphalt: grain, worn wheel tracks, old patches and fine cracks.
   alb=vec3(.082,.084,.09)*(.86+.22*ns(w*1.1));
   bool ns_=N&&S&&!E&&!W,ew=E&&W&&!N&&!S;
   float mid=ns_?a.x:ew?a.y:9.,along=ns_?w.y:w.x;
   if(px<.12)alb*=.8+.4*h21(floor(w*28.));
   alb*=1.-.13*smoothstep(.55,.0,abs(abs(mid-1.8)-.8));
   vec2 pc=floor(w/vec2(3.1,2.3));if(h21(pc+7.)>.93)alb*=.72;
   if(px<.06){float cr=abs(ns(w*.9)-.5);alb*=mix(.55,1.,smoothstep(.0,.018,cr+.02*step(.45,ns(w*.23))));}
   float gut=min(abs(a.x-R),abs(a.y-R));if(ns_||ew)alb*=mix(.7,1.,smoothstep(.0,.45,gut));
   if(dist<520.){float aa=max(px,.01),worn=.45+.2*ns(w*3.);
    if(ns_||ew){alb=mix(alb,vec3(worn),(1.-smoothstep(.07,.07+aa,mid))*step(fract(along/6.),.5));
     alb=mix(alb,vec3(worn),(1.-smoothstep(.05,.05+aa,abs(mid-3.25)))*.8);}
    if(arms>=3){bool ax=a.x>a.y;vec2 s=ax?q:q.yx;bool arm=ax?(q.x>0.?E:W):(q.y<0.?N:S);
     if(arm&&abs(s.x)>4.1&&abs(s.x)<5.7&&abs(s.y)<3.4&&fract(s.y+.25)<.5)alb=vec3(worn+.08);
     if(arm&&abs(s.x)>5.78&&abs(s.x)<5.98&&abs(s.y)<3.3&&((ax?s.y:-s.y)*sign(s.x)<0.))alb=vec3(worn+.17);}
    vec2 m=vec2(c)*${CELL}.+${CELL / 2}.+vec2(1.7,-1.1);float md=length(w-m);if(h21(vec2(c))>.72&&md<.42)alb=vec3(.05)*(md>.36?1.8:1.+step(.5,fract(w.x*9.)));}
  }else{
   // Pavers in running bond with a stone kerb along the road.
   float edge=9.;vec2 e2=a-R;
   bool h=q.x>0.?E:W,v=q.y>0.?S:N;
   if(e2.x>0.&&e2.y>0.){if(h&&v){vec2 k=min(e2-${ROUND},0.);edge=${ROUND}-length(k);if(k.x==0.||k.y==0.)edge=min(k.x==0.?e2.y:9.,k.y==0.?e2.x:9.);}else if(h)edge=e2.y;else if(v)edge=e2.x;}
   else edge=max(e2.x,e2.y);
   alb=vec3(.36,.345,.32);
   if(edge<.24){alb=vec3(.47,.46,.435)*(.9+.2*ns(w*6.));}
   else{float row=floor(w.y/.25);vec2 id=vec2(floor(w.x/.5+mod(row,2.)*.5),row),t=vec2(fract(w.x/.5+mod(row,2.)*.5)*.5,fract(w.y/.25)*.25);
    float gap=min(min(t.x,.5-t.x),min(t.y,.25-t.y)),fade=1.-smoothstep(.03,.14,px);
    alb*=mix(1.,(.84+.3*h21(id))*mix(.55,1.,smoothstep(.004,.016+px,gap)),fade);
    alb=mix(alb,vec3(.30,.20,.16)*(.85+.3*h21(id)),step(.24,edge)*step(edge,.74)*.75);}
   alb*=.88+.22*ns(w*.7);

  }
  if(u_night>.02&&dist<700.)for(int k=0;k<5;k++){vec2 l;ivec2 o=k==0?ivec2(0):k==1?ivec2(1,0):k==2?ivec2(-1,0):k==3?ivec2(0,1):ivec2(0,-1);
   if(lampAt(c+o,l)){l-=w;glow+=alb*vec3(1.,.74,.42)*2.3*u_night/(1.+dot(l,l)*.07)*smoothstep(15.,9.,length(l));}}
 }else if((f&64u)!=0u&&k!=10u&&k!=8u){vec2 q=abs(w-(vec2(c)+.5)*${CELL}.);alb=mix(alb,vec3(.33,.32,.29)*(.9+.2*ns(w*3.)),.18);}
 // Reflective yellow markings on the upper part of the bridge parapet.
 if((f&144u)==144u && v_p.y-ground(w)>.92){
  float band=step(.5,fract((w.x+w.y+v_p.y)*.65));
  alb=mix(vec3(.095,.12,.14),vec3(.95,.62,.09),band);
 }
 if(d.a>8u){float r=float(d.a)/255.;alb=mix(alb,vec3(.30,.33,.10),r*.6);glow+=vec3(.05,.16,.02)*r*u_night;}
 vec2 px=max(fwidth(w),vec2(.03));
 if(u_politics>0.&&d.b>0u){
  uint town=texelFetch(u_city,c,0).r;
  vec2 q=w-vec2(c)*${CELL}.;
  float outer=0.,inner=0.;
  for(int i=0;i<4;i++){
   ivec2 t=c+(i==0?ivec2(-1,0):i==1?ivec2(1,0):i==2?ivec2(0,-1):ivec2(0,1));
   float dist=i==0?q.x:i==1?${CELL}.-q.x:i==2?q.y:${CELL}.-q.y;
   float unit=i<2?px.x:px.y;
   if(any(lessThan(t,ivec2(0)))||any(greaterThanEqual(t,ivec2(int(u_n))))||cell(t).b!=d.b)
    outer=max(outer,1.-smoothstep(.6,1.1,dist/min(3.,.65+unit*2.)));
   else if(texelFetch(u_city,t,0).r!=town)
    inner=max(inner,1.-smoothstep(.3,1.,dist/min(2.,.3+unit)));
  }
  alb=mix(alb,u_country[int(d.b-1u)%64],.34+.07*float(town%3u));
  glow+=vec3(.15,.68,.87)*inner+vec3(.85,.48,.08)*outer;
 }
 float wet=smoothstep(.55,-.1,v_p.y);alb*=1.-wet*.45;
 o=vec4(finish(lit(alb,v_p,n,1.)+glow,v_p),1.);}`;

/** Raised pavements use the surface of the terrain below them. */
export const STREET_VS = `
layout(location=0) in vec3 a_p;layout(location=1) in vec3 a_n;uniform mat4 u_vp;out vec3 v_p;out vec3 v_n;
void main(){v_p=a_p;v_n=a_n;gl_Position=u_vp*vec4(a_p,1.);}`;

export const WATER_VS = `
layout(location=0) in vec2 a_p;uniform mat4 u_vp;uniform float u_n;uniform vec3 u_eye;out vec3 v_p;
void main(){vec2 c=vec2(u_n*4.);v_p=vec3(c+a_p*u_n*20.,0.);v_p=vec3(v_p.x,0.,v_p.y);gl_Position=u_vp*vec4(v_p,1.);}`;
export const WATER_FS = `
in vec3 v_p;out vec4 o;
${WORLD}${NOISE}${LIGHT}
void main(){vec2 w=v_p.xz;bool in_=all(greaterThan(w,vec2(0)))&&all(lessThan(w,vec2(u_n*${CELL}.)));
 float depth=in_?max(-ground(w),0.):18.;
 float t=u_time,dist=length(v_p-u_eye);
 float fade=1./(1.+dist*.006);
 vec2 g=vec2(ns(w*.45+t*.55)-ns(w*.45+vec2(.9,0)+t*.55),ns(w*.45+t*.55)-ns(w*.45+vec2(0,.9)+t*.55))*.55
  +vec2(ns(w*.13-t*.2)-ns(w*.13+vec2(.5,0)-t*.2),ns(w*.13-t*.2)-ns(w*.13+vec2(0,.5)-t*.2))*.7;
 vec3 n=normalize(vec3(g.x*fade,1.,g.y*fade));
 vec3 v=normalize(u_eye-v_p);float fr=.03+.97*pow(1.-max(dot(n,v),0.),5.);
 vec3 r=reflect(-v,n);
 vec3 deep=mix(vec3(.05,.21,.23),vec3(.012,.06,.105),smoothstep(0.,9.,depth));
 vec3 c=deep*(u_skyCol+u_sunCol*max(u_sunDir.y,0.)*.6);
 vec3 sky=mix(u_fogCol,u_skyCol*1.25,max(r.y,0.));
 c=mix(c,sky,fr);
 c+=u_sunCol*pow(max(dot(r,u_sunDir),0.),220.)*2.5;
 float foam=smoothstep(.75,.0,depth+ns(w*.7+t*.3)*.5-.15)*smoothstep(.3,.65,ns(w*1.6-t*.25));
 c=mix(c,vec3(.85)*(u_skyCol+u_sunCol*.6),foam*.7);
 float a=in_?clamp(.45+depth*.16+fr,.0,.97)*smoothstep(0.,.12,depth):1.;
 o=vec4(finish(c,v_p),a);}`;

export const BUILDING_VS = `
layout(location=0) in vec3 a_p;layout(location=1) in vec4 a_n;layout(location=2) in vec4 a_c;layout(location=3) in vec2 a_uv;layout(location=4) in uint a_slot;
uniform mat4 u_vp;out vec3 v_p;out vec3 v_n;out vec3 v_c;out vec2 v_uv;flat out int v_mat;flat out int v_dmg;flat out uint v_slot;flat out uint v_info;flat out int v_turn;
void main(){v_p=a_p;v_n=a_n.xyz;v_c=a_c.rgb;v_uv=a_uv;int tag=int(a_c.a*255.+.5);v_mat=tag&31;v_turn=(tag>>5)|int(a_slot>>31)<<3;v_dmg=int(a_n.w*127.+.5);v_slot=a_slot&65535u;v_info=(a_slot>>16)&32767u;gl_Position=u_vp*vec4(a_p,1.);}`;
export const BUILDING_FS = `
in vec3 v_p;in vec3 v_n;in vec3 v_c;in vec2 v_uv;flat in int v_mat;flat in int v_dmg;flat in uint v_slot;flat in uint v_info;flat in int v_turn;out vec4 o;
uniform highp usampler2D u_flags;uniform ivec4 u_open,u_from;uniform highp usampler2D u_roomMeta,u_roomBits;
${NOISE}${LIGHT}
float crack(vec2 f,vec2 lo,vec2 hi,vec2 id,float seed){vec2 s=(f-(lo+hi)*.5)/(hi-lo)*2.-(vec2(h21(id+seed),h21(id+seed+4.))-.5);float a=atan(s.y,s.x)*1.6+ns(s*3.+seed*40.)*.7,l=length(s);
 float ray=abs(fract(a+seed)-.5)*l,ring=abs(fract(l*2.4+floor(a+seed)*.37)-.5),w=max(fwidth(l)*1.2,.02);
 return max(1.-smoothstep(w*.4,w*1.2,ray),(1.-smoothstep(w*.6,w*2.,ring))*.6*step(l,1.1));}
vec3 cover(vec2 f,vec2 lo,vec2 hi,float seed){vec2 s=(f-lo)/(hi-lo);
 if(seed>.4){float gx=s.x*3.,grain=ns(vec2(gx,s.y*26.)+seed*50.);return vec3(.46,.31,.16)*(.72+.45*grain)*(.85+.3*h21(vec2(floor(gx),seed)))*smoothstep(0.,.05,min(fract(gx),1.-fract(gx)));}
 float fold=ns(s*vec2(5.,3.)+seed*30.),tape=step(min(min(s.x,1.-s.x),min(s.y,1.-s.y)),.05);return mix(mix(vec3(.42,.47,.5),vec3(.68,.72,.74),fold),vec3(.5,.42,.2),tape);}
// Faceted remnants fixed to the pane, shared by real and distant windows.
float shardEdge(vec2 f,vec2 lo,vec2 hi,float seed){
 vec2 uv=(f-lo)/(hi-lo),edge=min(uv,1.-uv);
 bool vertical=edge.x<edge.y;
 float side=vertical?step(.5,uv.x):2.+step(.5,uv.y);
 float t=(vertical?uv.y:uv.x)*9.+seed;
 vec2 key=vec2(floor(t),side+seed*79.);
 float peak=.18+.64*h21(key);
 float triangle=min(fract(t)/peak,(1.-fract(t))/(1.-peak));
 float reach=.008+triangle*.18*pow(h21(key+3.),1.6);
 return min(edge.x,edge.y)-reach;
}
// A single occupancy bitset serves actual geometry and both facade LODs.
bool roomLamp(vec2 at,float height){
 uvec4 m=texelFetch(u_roomMeta,ivec2(int(v_slot&1023u),int(v_slot>>10)),0);
 if(m.w==0u)return false;
 int nx=int(m.z&255u),nz=int((m.z>>8)&255u),floors=int(m.z>>16);
 vec2 dims=vec2(float(nx),float(nz)),origin=vec2(float(m.x&65535u),float(m.x>>16))*12.+2.5;
 vec2 g=floor((at-origin)*dims/(dims*6.-5.));
 int y=int(floor((height-uintBitsToFloat(m.y)+.005)/3.));
 if(any(lessThan(g,vec2(0)))||any(greaterThanEqual(g,dims))||y<0||y>=floors)return false;
 uint c=uint(y*nx*nz+int(g.y)*nx+int(g.x)),a=m.w+(c>>5);
 return ((texelFetch(u_roomBits,ivec2(int(a&1023u),int(a>>10)),0).r>>(c&31u))&1u)!=0u;
}
const vec3 PAINT[8]=vec3[8](vec3(.847,.796,.69),vec3(.765,.804,.749),vec3(.812,.827,.847),vec3(.863,.776,.714),vec3(.788,.761,.812),vec3(.878,.863,.812),vec3(.604,.596,.565),vec3(.91,.902,.878));
const vec3 CLOTH[7]=vec3[7](vec3(0),vec3(.49,.294,.263),vec3(.247,.373,.451),vec3(.369,.42,.306),vec3(.541,.451,.314),vec3(.357,.29,.42),vec3(.604,.58,.533));
/** Integral of a repeated interval: filter the pattern over the projected pixel,
 * including pixels spanning several bays/storeys. No texture atlas or extra mesh. */
vec2 tileIntegral(vec2 x,vec2 lo,vec2 hi){return floor(x)*(hi-lo)+clamp(fract(x)-lo,vec2(0),hi-lo);}
float tileBox(vec2 f,vec2 lo,vec2 hi,vec2 width){
 vec2 halfPixel=width*.5;
 vec2 a=(tileIntegral(f+halfPixel,lo,hi)-tileIntegral(f-halfPixel,lo,hi))/width;
 return clamp(a.x*a.y,0.,1.);
}
/** Brick, panels or plaster, a stone plinth and dirt near the ground; h is the height over the ground.
 * At a distance retain the same average pigment, filtering out only subpixel detail. */
vec3 facade(vec3 alb,vec2 q,float h){float k=h21(vec2(float(v_slot),3.)),px=max(fwidth(q.x),fwidth(q.y));
 if(px<1.4)alb*=mix(.98,.92+.12*ns(q*.8),1.-smoothstep(.4,1.4,px));else alb*=.98;
 if(k<.36){if(px<.10){float row=floor(q.y/.09),x=q.x/.27+mod(row,2.)*.5;vec2 t=vec2(fract(x)*.27,fract(q.y/.09)*.09);float gap=min(min(t.x,.27-t.x),min(t.y,.09-t.y)),fade=1.-smoothstep(.02,.10,px);
  alb*=mix(vec3(.86,.72,.66),mix(vec3(1.12),vec3(.95,.72,.62)*(.8+.35*h21(vec2(floor(x),row))),smoothstep(.003,.012+px*.5,gap)),fade);}
  else alb*=vec3(.86,.72,.66);}
 else if(k<.68){float e=min(fract(h/3.),1.-fract(h/3.))*3.;alb*=mix(.985,mix(.7,1.,smoothstep(.015,.03+px,e)),1.-smoothstep(.06,.65,px));if(px<.05)alb*=mix(1.,.94+.1*h21(floor(q*40.)),1.-smoothstep(.02,.05,px));}
 else if(px<.10)alb*=mix(1.,.9+.14*ns(q*14.)+.05*h21(floor(q*60.)),1.-smoothstep(.025,.10,px));
 float plinthAA=min(.45,fwidth(h)*.5);if(h<.46+plinthAA){vec2 t=vec2(fract(q.x/.8),h);float stone=px<.5?.85+.3*ns(q*4.):1.;alb=mix(vec3(.23,.225,.215)*stone,alb,smoothstep(.45-plinthAA,.46+plinthAA,h));if(px<.05&&h<.45)alb*=mix(1.,mix(.7,1.,smoothstep(0.,.02,min(t.x,1.-t.x))),1.-smoothstep(.02,.05,px));}
 return alb*mix(.72,1.,smoothstep(0.,1.3,h));}

void main(){
 bool opened=any(equal(ivec4(int(v_slot)),u_open));
 // From the rooms the outer shell is only in the way.
 if(opened&&(v_mat<12||v_mat==19)&&!gl_FrontFacing)discard;
 uint fl=texelFetch(u_flags,ivec2(int(v_slot&1023u),int(v_slot>>10)),0).r;
 bool power=(fl&1u)!=0u;
 vec3 n=normalize(v_n);vec3 alb=pow(v_c,vec3(2.2));float ao=1.,rough=1.;vec3 glow=vec3(0);
 float dist=length(v_p-u_eye);
 vec2 q=abs(n.y)>.5?v_p.xz:vec2(abs(n.x)>.5?v_p.z:v_p.x,v_p.y);
 int wear=(v_dmg>>2)&3,pane=v_dmg&3;bool broken=pane==2;
 vec3 v=normalize(v_p-u_eye);
 if(v_mat==15){int type=(v_dmg>>2)&3;vec2 id=floor(v_uv),f=fract(v_uv);
  vec2 lo=type==0?vec2(.24,.3):type==1?vec2(.03,.05):vec2(.06,.12),hi=type==0?vec2(.76,.82):type==1?vec2(.97,.93):vec2(.94,.76);
  if(any(lessThan(f,lo))||any(greaterThan(f,hi)))discard;
  float seed=h21(id+float(v_slot)*1.37+n.xz*9.);vec3 c=(u_skyCol+u_sunCol*.2)*.55;
  if(pane==1){if(crack(f,lo,hi,id,seed)<.4)discard;}
  else if(pane==2){float edge=shardEdge(f,lo,hi,seed);if(edge>0.)discard;
   c*=mix(vec3(.35,.53,.65),vec3(.86,.95,1.),smoothstep(-.009,0.,edge));}
  else c=cover(f,lo,hi,seed)*(u_skyCol*.4+(power&&(v_dmg&64)==0&&roomLamp(v_p.xz-n.xz*.08,v_p.y)?vec3(.5,.43,.32):vec3(.02)));
  o=vec4(finish(c,v_p),1.);return;}
 if(v_mat>=12&&v_mat<19){
  if(v_mat==13){float row=floor(v_p.x/.16);alb*=(.78+.3*h21(vec2(row,floor(v_p.z/1.3+h21(vec2(row))*3.))))*(.88+.2*ns(vec2(v_p.x*14.,v_p.z*1.6)))*smoothstep(0.,.06,min(fract(v_p.x/.16),1.-fract(v_p.x/.16))+.03);}
  else if(v_mat==14){vec2 t=v_p.xz/.45;alb*=(.92+.1*h21(floor(t)))*mix(.72,1.,smoothstep(0.,.035,min(min(fract(t.x),1.-fract(t.x)),min(fract(t.y),1.-fract(t.y)))));}
  else alb*=.95+.07*ns(q*3.);
  vec3 to=vec3(v_uv.x,1.7,v_uv.y);float reach=dot(v_uv,v_uv);
  // Indoor ambient light is continuous across module boundaries. Bit 8 means
  // damaged interior / missing fixture, not an aperture to the sky: even a
  // suspended tile hanging under an intact concrete slab used to receive
  // extra daylight, producing a bright rectangular patch across the corridor.
  // Keep real material, normal and occupancy-driven lamp differences instead.
  vec3 l=mix(u_groundCol,u_skyCol,.55)*(.42+.12*n.x+.08*n.z);
  float day=1.-u_night;
  // Interior surfaces and distant windows consult exactly the same room state.
  bool on=power&&roomLamp(v_p.xz+v_uv,v_p.y);
  if(on&&(v_dmg&72)!=8)l+=vec3(1.,.84,.62)*mix(.95,.5,day)*(max(dot(n,normalize(to)),0.)*.75+.4)/(1.+reach*.13);
  for(int k=0;k<6;k++){vec3 w=u_flash[k].xyz-v_p;float r=u_flash[k].w;if(r>0.)l+=vec3(1.,.55,.22)*r*r*.5/(dot(w,w)+r*2.);}
  vec3 c=alb*l;if(on&&v_mat==16)c=alb*(.75+.25*step(.3,fract(v_p.y*9.)));if(on&&v_mat==17)c=alb*1.7;
  if((v_dmg&48)!=0){
   float ash=ns(q*3.)*.7+ns(q*16.)*.3;
   c=mix(c,vec3(.029,.022,.018)*(.28+ash)*l,(v_dmg&32)!=0?.96:.68+.27*ash);
  }
  o=vec4(finish(c,v_p),1.);return;}
 if(v_mat==0||v_mat==7||v_mat==8){
  vec2 id=floor(v_uv),f=fract(v_uv);
  vec2 lo=v_mat==0?vec2(.24,.3):v_mat==7?vec2(.03,.05):vec2(.06,.12),hi=v_mat==0?vec2(.76,.82):v_mat==7?vec2(.97,.93):vec2(.94,.76);
  vec2 footprint=clamp(fwidth(v_uv),vec2(.001),vec2(32.));
  float win=tileBox(f,lo,hi,footprint);
  float pixel=max(footprint.x,footprint.y);
  // The real rooms are behind this glass: leave only the opening.
  bool emptyPane=(v_dmg&16)!=0;
  if((emptyPane||pane==2)&&(v_info>>12&7u)==7u&&win>.5)discard;
  if(opened&&win>.5){ivec4 fl4=ivec4(int(id.y))-u_from;bvec4 me=equal(ivec4(int(v_slot)),u_open);for(int k=0;k<4;k++)if(me[k]&&fl4[k]>=0&&fl4[k]<=2)discard;}
  if(v_mat==0)alb=facade(alb,q,v_uv.y*3.);else if(pixel<.5)alb*=mix(.98,.93+.1*ns(q*.8),1.-smoothstep(.15,.5,pixel));else alb*=.98;
  float cells=float((v_info>>8)&15u),wide=cells>0.?6.-5./cells:5.;vec2 size=vec2(wide,3.);
  if(!emptyPane&&v_mat==0){
   float surround=tileBox(f,lo-.09/size,hi+.09/size,footprint);
   // Compensate for the glass mix below so the filtered white trim stays visible.
   alb=mix(alb,vec3(.70,.69,.66),clamp((surround-win)/max(1.-win,.001),0.,1.)*.85);
   float sill=tileBox(f,vec2(lo.x-.16/wide,lo.y-.06),vec2(hi.x+.16/wide,lo.y-.005),footprint);
   alb=mix(alb,vec3(.38),clamp(sill/max(1.-win,.001),0.,1.));}
  vec3 glass=vec3(0);
  // Everything behind the glass is worked out only where there is a window.
  if(win>0.){
  bool live=power&&(v_dmg&64)==0;
  float seed=h21(id+float(v_slot)*1.37+n.xz*9.);
  float roomDetail=(1.-smoothstep(125.,280.,dist))*(1.-smoothstep(.075,.36,pixel));
  vec3 tx=abs(n.x)>.5?vec3(0,0,1):vec3(1,0,0),ray=vec3(dot(v,tx),v.y,max(-dot(v,n),.05));
  // The glass sits deeper than the wall, so the sides of the opening are visible.
  bool reveal=false;
  float recess=(1.-smoothstep(75.,145.,dist))*(1.-smoothstep(.02,.14,pixel));
  if(win>.5&&recess>0.&&v_mat!=7){vec2 g=f+ray.xy/ray.z*.13/size*recess;reveal=any(lessThan(g,lo))||any(greaterThan(g,hi));if(!reveal)f=g;}
  // Room behind the glass, traced as a box and painted like the real one.
  uint floor_=v_info&3u;vec3 paint=v_info>0u?pow(PAINT[int((v_info>>2)&7u)],vec3(2.2)):vec3(.5,.47,.42);
  bool lamps=live&&roomLamp(v_p.xz-n.xz*.08,v_p.y);
  vec3 room=paint*.5,beyond=vec3(0);float through=0.;
  if(roomDetail>0.){
   vec2 p0=f*size;float tb=wide/ray.z,tu=(ray.x>0.?wide-p0.x:p0.x)/max(abs(ray.x),1e-4),tv=(ray.y>0.?2.88-p0.y:p0.y)/max(abs(ray.y),1e-4);
   float t=max(min(tb,min(tu,tv)),0.);vec3 hit=vec3(p0+ray.xy*t,ray.z*t);
   if(t==tv){if(ray.y>0.){room=vec3(.75);if(max(abs(hit.x-wide*.5),abs(hit.z-wide*.5))<.3)room=lamps?vec3(3.):vec3(.8);}
    else room=floor_==0u?vec3(.42,.25,.12)*(.8+.3*h21(vec2(floor(hit.x/.16),7.))):floor_==1u?vec3(.6,.5,.35):vec3(.32,.31,.29);}
   else{room=paint;float u=t==tb?hit.x-wide*.5:hit.z-wide*.5,hh=hit.y;uint k=(v_info>>12)&7u;float o=(seed-.5)*1.2;
    if(k==1u&&abs(u-o)<1.&&hh<.85)room=hh<.45?vec3(.12,.07,.04):CLOTH[1+int(seed*5.9)]*CLOTH[1+int(seed*5.9)]*1.3;
    else if(k==2u&&abs(u-o)<.9&&hh<1.2&&(hh>.72&&hh<.8||abs(u-o)>.8&&hh<.8||hh>.8&&abs(u-o)<.3))room=hh>.8?vec3(.02,.03,.04):vec3(.25,.13,.06);
    else if(k==3u&&abs(u-o)<1.1&&hh<2.)room=fract(hh*2.2)<.12?vec3(.3,.18,.09):.25+.4*vec3(h21(floor(vec2(u*7.,hh*2.2))),h21(floor(vec2(u*7.,hh*2.2))+5.),h21(floor(vec2(u*7.,hh*2.2))+9.));
    else if(k==4u&&abs(u-o)<1.2&&hh<1.7)room=hh>1.1&&hh<1.4?vec3(.5,.42,.1):vec3(.08,.18,.12);
    if(hh<.1)room*=.6;
    // The side wall of a corner room is a facade too, with windows of its own.
    if(t!=tb&&v_turn>0&&(ray.x>0.)==(v_turn>5)){
     int state=(v_turn-1)%5;vec2 g=vec2(hit.z/wide,hit.y/3.),a=v_mat==7?lo:vec2(.24,.3),b=v_mat==7?hi:vec2(.76,.82);
     float s2=h21(vec2(id.y,float(v_slot)*1.37+float(v_turn)));
     if(state==4){float rag=.05+.07*ns(g*9.+s2*20.);a=vec2(rag);b=vec2(1.-rag);}
     vec2 r2=min(g-a,b-g)*size;float inset=min(r2.x,r2.y);
     if(inset>0.){
      if(state==3)room=cover(g,a,b,s2);
      else if(state!=4&&(inset<.06||state<2&&abs(g.x-.5)*wide<.035))room=v_mat==7?vec3(.3,.33,.36):vec3(.72);
      else{through=1.;beyond=v.y>0.?mix(u_fogCol,u_skyCol*1.2,clamp(v.y*2.,0.,1.)):mix(u_fogCol,vec3(.12,.17,.07)*(u_skyCol+u_sunCol*.5),clamp(-v.y*5.,0.,1.));
       if(state<2)beyond*=.88;
       if(state==1)beyond=mix(beyond,vec3(.75,.8,.82)*(u_skyCol+u_sunCol*.3),crack(g,a,b,id+3.,s2)*.55);
       if(state==2&&shardEdge(g,a,b,s2)<=0.)beyond=mix(beyond*.7,vec3(.6,.68,.72)*u_skyCol,.4);}
     }
    }}
   room*=1.-.35*clamp(hit.z/wide,0.,1.);room=mix(paint*.5,room,roomDetail);through*=roomDetail;}
  int cloth=int((v_info>>5)&7u);
  if(cloth>0){
   float curtains=tileBox(f,lo,vec2(lo.x+.24/wide,hi.y),footprint)+tileBox(f,vec2(hi.x-.24/wide,lo.y),hi,footprint);
   float drape=clamp(curtains/max(win,.001),0.,1.);
   through*=1.-drape;room=mix(room,pow(CLOTH[min(cloth,6)],vec3(2.2))*mix(.99,.7+.45*abs(sin(f.x*wide*45.)),1.-smoothstep(.01,.07,pixel)),drape);}
  vec3 lamp=mix(vec3(1.,.72,.4),vec3(1.,.86,.66),seed);
  glass=room*(mix(u_groundCol,u_skyCol,.55)*.42+(lamps?lamp*mix(.32,.72,u_night):vec3(0)));
  glass=mix(glass,beyond,through);
  float fr=.04+.96*pow(1.-max(-dot(v,n),0.),5.);
  vec3 r=reflect(v,n);
  vec3 sky=mix(u_fogCol,u_skyCol*1.3,clamp(r.y*1.4+.1,0.,1.));sky+=u_sunCol*pow(max(dot(r,u_sunDir),0.),90.)*2.;
  if(v_mat==7)glass=mix(glass,alb*(u_skyCol+u_sunCol*.3)*.6,.45);
  if(broken){if(shardEdge(f,lo,hi,seed)>0.)glass=mix(room*.35*u_skyCol,beyond,through);else glass=mix(glass,sky,.35);}
  else glass=mix(glass,sky,clamp(fr*1.5+.08,0.,.85));
  if(pane==1)glass=mix(glass,vec3(.75,.8,.82)*(u_skyCol+u_sunCol*.3),crack(f,lo,hi,id,seed)*.55);
  if(pane==3)glass=lit(cover(f,lo,hi,seed),v_p,n,1.);
  if(!reveal&&!emptyPane){
   float inner=tileBox(f,lo+.06/size,hi-.06/size,footprint);
   float bars=pane<2?tileBox(f,vec2(.5-.035/wide,lo.y+.06/size.y),vec2(.5+.035/wide,hi.y-.06/size.y),footprint):0.;
   float frame=clamp((win-inner+bars)/max(win,.001),0.,1.);
   if(frame>0.)glass=mix(glass,lit(v_mat==7?vec3(.3,.33,.36):vec3(.72),v_p,n,1.)*.85,frame);
  }
  if(reveal)glass=mix(glass,lit(alb*.62,v_p,n,1.)*.75,recess);
  }
  vec3 base=lit(alb,v_p,n,1.);
  if(wear>0){float s=ns(q*.9+float(v_slot))*.6+ns(q*2.7)*.4;float w=smoothstep(1.-float(wear)*.24,1.02-float(wear)*.2,s+.25);base*=mix(1.,.28,w);}
  if(emptyPane)glass=vec3(.009,.007,.006)*(.6+ns(q*4.));
  if((v_dmg&32)!=0){
   float grain=.7*ns(q*1.8)+.3*ns(q*13.);
   float streak=abs(f.x-.5+.15*(grain-.5));
   float plume=1.-smoothstep(.13,.55,streak+.16*(.5-grain));
   base*=mix(1.,.035+.13*grain,clamp(plume+.22*grain,0.,1.));
  }
  base=mix(base,glass,win);
  o=vec4(finish(base+glow,v_p),1.);return;}
 if(v_mat==21){
  float grit=ns(q*12.), soot=ns(q*2.7);
  float rim=v_uv.y+.32*(soot-.5)+.18*(grit-.5);
  float plume=smoothstep(.1,.85,soot+.22*grit);
  alb=facade(alb,q,1.5)*mix(.58,.085,plume)*mix(1.,.19,smoothstep(.12,.94,rim));
  alb=mix(alb,vec3(.036,.028,.023)*(.5+grit),smoothstep(.88,.99,rim));
 }
 else if(v_mat==22){
  float u=v_uv.x/.52,px=fwidth(u),seam=min(fract(u),1.-fract(u));
  float rib=1.-smoothstep(.018,.085+px*.35,seam);
  alb*=mix(.96,mix(.91,1.18,rib),1.-smoothstep(.12,.6,px));
 }
 else if(v_mat==19)alb=facade(alb,q,v_uv.y);
 else if(v_mat==20){float px=fwidth(q.x)+fwidth(q.y);vec2 t=fract(q/.4);alb*=(.86+.24*h21(floor(q/.4)))*mix(1.,mix(.6,1.,smoothstep(0.,.04,min(min(t.x,1.-t.x),min(t.y,1.-t.y)))),1.-smoothstep(.05,.25,px));}
 else if(v_mat==1)alb=mix(vec3(.20,.20,.205),alb*.5,.3)*(.8+.4*ns(q*.9));
 else if(v_mat==2){vec2 uv=v_uv*vec2(2.2,2.6);float px=max(fwidth(uv.x),fwidth(uv.y));if(px<1.){float r=fract(uv.y);alb*=mix(.951,.72+.28*smoothstep(0.,.35,r)+.16*(h21(floor(uv))-.5),1.-smoothstep(.12,1.,px));}else alb*=.951;}
 else if(v_mat==3){float s=ns(q*1.6)*.6+ns(q*5.)*.4;alb=mix(vec3(.13,.11,.10),vec3(.36,.33,.29),s);alb*=.75+.25*step(.12,fract((v_p.y)/3.));}
 else if(v_mat==4)alb*=.86+.22*ns(q*.6);
 else if(v_mat==5)alb=fract(v_uv.y/6.)<.5?pow(v_c,vec3(2.2)):vec3(.72,.71,.68);
 else if(v_mat==6)alb*=.85+.2*step(.12,fract(q.x*.9));
 else if(v_mat==9)glow=power?alb*(.15+u_night*2.2):vec3(0);
 else if(v_mat==11)glow=power?alb*(.3+u_night*2.):vec3(0);
 o=vec4(finish(lit(alb,v_p,n,ao)+glow,v_p),1.);}`;

export const SHADE_FS = `
in vec3 v_p;in vec3 v_n;in vec3 v_c;flat in float v_glow;out vec4 o;
${LIGHT}
void main(){vec3 n=normalize(v_n);vec3 a=pow(v_c,vec3(2.2));o=vec4(finish(lit(a,v_p,n,1.)+a*v_glow,v_p),1.);}`;

/** People and vehicles, animated entirely on the GPU between two simulation frames. */
export const AGENT_VS = `
layout(location=0) in vec3 a_p;layout(location=1) in vec3 a_n;layout(location=2) in vec2 a_tag;
layout(location=3) in vec4 a_move;layout(location=4) in uvec2 a_info;layout(location=5) in float a_y;layout(location=6) in vec4 a_motion;uniform float u_lamp,u_big;
uniform mat4 u_vp;uniform float u_alpha,u_clock,u_poseTime;uniform int u_class,u_motionMode;uniform uint u_hide;uniform float u_nightV;uniform vec3 u_uniform[64];
out vec3 v_p;out vec3 v_n;out vec3 v_c;flat out float v_glow;
${WORLD}${GESTURES_GLSL}
float r1(uint s,uint k){uint h=(s+k*97u)*0x9E3779B1u;h^=h>>15;h*=0x85EBCA77u;h^=h>>13;return float(h&1023u)/1023.;}
void rx(inout vec3 p,inout vec3 n,float y,float z,float a){float c=cos(a),s=sin(a);p.yz-=vec2(y,z);p.yz=vec2(p.y*c-p.z*s,p.y*s+p.z*c)+vec2(y,z);n.yz=vec2(n.y*c-n.z*s,n.y*s+n.z*c);}
void rz(inout vec3 p,inout vec3 n,float x,float y,float a){float c=cos(a),s=sin(a);p.xy-=vec2(x,y);p.xy=vec2(p.x*c-p.y*s,p.x*s+p.y*c)+vec2(x,y);n.xy=vec2(n.x*c-n.y*s,n.x*s+n.y*c);}
void main(){
 uint i=a_info.y,seed=(i>>12)&4095u;int anim=int((i>>8)&15u);uint ctry=(i>>24)&63u;
 bool child=(i&0x40000000u)!=0u,fem=(i&0x80000000u)!=0u;
 if(a_info.x==u_hide){gl_Position=vec4(2,2,2,1);return;}
 vec2 w=mix(a_move.xy,a_move.zw,u_alpha);
 float ang=float(i&255u)/256.*6.2831853;if(u_class<2&&u_motionMode!=0)ang=u_motionMode==1?mix(a_motion.x,a_motion.y,u_alpha):a_motion.x;vec3 p=a_p,n=a_n;int slot=int(a_tag.x+.5),limb=int(a_tag.y+.5);
 bool indoors=a_y>-900.;float y=indoors?a_y:ground(w)+kerb(w);v_glow=0.;
 bool army=anim==3||anim==6,duty=anim>=8&&anim<12,held=anim==12,down=anim==4||anim==5||held;
 if(u_class<2){
  // Indoor motion bit 16 is sampled from the same module lamp mask
  // that lights the room and its exterior windows. Preserve the previous
  // no-lamp ambient, other actor classes, mood, gaze and model detail.
  bool roomLit=u_motionMode!=2||(uint(a_motion.y+.5)&65536u)!=0u;
  v_glow=indoors?(roomLit?u_lamp:.05):u_big>1.?.55:0.;
  float moved=distance(a_move.xy,a_move.zw);
  float gait=step(.004,moved);
  if(u_motionMode!=0){uint packedGait=uint(a_motion.z+.5);gait=mix(float(packedGait&255u)/255.,float(packedGait>>8u&255u)/255.,u_motionMode==1?u_alpha:1.);}
  if(down||anim==7||anim==14||anim==15)gait=0.;
  bool walk=gait>.015&&!down;
  bool civilianWalk=!indoors&&u_motionMode==1&&(anim==0||anim==1);
  float run=anim==2?1.:0.,sp=(run>0.?11.:7.4)*(child?1.2:1.)*(.94+.12*r1(seed,7u));
  float stand=u_clock*.7+float(seed)*1.7;
  uint indoorBits=indoors&&u_motionMode==2?uint(a_motion.y+.5):0u;
  uint indoorRole=indoorBits>>6u&3u;
  float indoorGaze=indoors&&u_motionMode==2?float(indoorBits>>8u&255u)/255.*2.4-1.2:0.;
  bool chatting=anim==13||indoorRole!=0u;
  bool speaker=indoors?indoorRole==1u:anim==13&&(ctry&32u)!=0u;
  float talk=speaker?1.:0.,listen=chatting&&!speaker?1.:0.;
  float speechTime=u_poseTime*.9+float(seed)*.13;
  int task=indoors?int(ctry&31u):-1;
  bool hands=indoors&&anim==14,cleaning=indoors&&anim==15,eating=indoors&&anim==7&&task==3,reading=indoors&&anim==7&&task==17;
  bool civil=!army&&!duty;
  bool usingPhone=indoors&&task==22&&(anim==7||anim==0)&&!walk;
  bool busy=!civil||down||hands||cleaning||eating||reading||chatting||run>0.||(indoors&&(task==2||task==6||task==8));
  vec3 action=u_class==0?chooseGesture(seed,u_poseTime,false,indoors,child,busy,usingPhone):vec3(0.);
  // Long idle gestures dissolve when the resident begins walking. Looks and
  // nods remain available on the move without stopping the route.
  if(action.x!=1.&&action.x!=4.&&action.x!=12.)action.y*=1.-smoothstep(.04,.70,gait);
  if(action.y<.001)action.x=0.;
  int act=int(action.x+.5);float amount=action.y,progress=action.z;
  // Real joy/energy from the core influence expressions. Indoor task bits
  // retain the existing activity plus a low-joy flag.
  uint mood=indoors&&u_motionMode==2?uint(a_motion.y+.5):ctry;
  float joy=indoors&&u_motionMode!=2?((ctry&32u)!=0u?.23:.76):float(mood&7u)/7.;
  float energy=indoors&&u_motionMode!=2?(task==1?.2:.74):!indoors&&chatting?float(mood>>3u&3u)/3.:float(mood>>3u&7u)/7.;
  float gesture=sin(u_clock*(task==13||task==16?7.:4.)+float(seed)*.17);
  float reach=hands?(task==13?-.92-.35*gesture:task==14?-1.3-.15*gesture:-1.0-.25*gesture):cleaning?-.8-.42*gesture:eating?-1.3-.35*gesture:reading?-1.05:0.;
  bool phoneShown=act==2&&amount>.24;
  bool droplet=slot==22;
  if(((slot==20||slot==21)&&!phoneShown)||(droplet&&(act!=11||progress<.49||progress>.84))||
     slot==11&&(!fem||!civil||r1(seed,11u)<.3)||slot==12&&(!fem||!civil||anim==7||down||r1(seed,12u)<.62)||slot==13&&(!civil||r1(seed,13u)<.5)||slot==14&&(!civil||r1(seed,14u)<(child?.45:.84)||anim==7||down)||slot==16&&(!civil||r1(seed,15u)<.86)){gl_Position=vec4(2,2,2,1);return;}
  float stride=6.2831853/(child?(run>0.?1.12:.83):(run>0.?1.62:1.18));
  float ph=u_motionMode==1?a_motion.w+min(moved,1.4)*stride*u_alpha:u_motionMode==2?a_motion.w:u_clock*sp+float(seed);
  float s=sin(ph)*gait,amp=run>0.?.85:.55;
  // Civilian leg travel spends 58% of a cycle moving backwards
  // under a supporting foot; the lifted return is eased instead of
  // an equally timed robotic sine sweep. Other poses stay unchanged.
  float walkHip=0.,walkKnee=0.;
  if(civilianWalk&&limb>=2&&limb<=9){
   float cycle=fract(ph/6.2831853+(limb%2==0?0.:.5));
   float swingT=clamp((cycle-.58)/.42,0.,1.);
   float stanceT=min(1.,cycle/.58);
   float footT=cycle<.58?stanceT:1.-swingT*swingT*(3.-2.*swingT);
   walkHip=gait*mix(-.36,.36,footT);
   walkKnee=.035+gait*(.035+.73*4.*swingT*(1.-swingT));
  }
  if(limb==10){if(!army){gl_Position=vec4(2,2,2,1);return;}rx(p,n,1.25,.1,anim==3?0.:.7);}
  if(slot<4||slot>10)p.xz*=limb==0?mix(.92,fem?1.05:1.16,r1(seed,16u)):1.;
  if(fem&&limb==0&&slot==2&&p.y>1.3)p.x*=.92;
  if(u_class==0){
   // Jointed gait with distance-based cadence and ease-in/out of motion.
   if(limb==8||limb==9){float g=limb==8?1.:-1.;rx(p,n,.5,0.,civilianWalk?walkKnee:.03+gait*(.05+max(0.,cos(ph)*g)*(.85+run*.75)+max(0.,-sin(ph)*g)*.12));}
   if(slot==12&&walk)p.z+=(p.x>0.?-s:s)*amp*(1.-p.y)*.55*(abs(p.x)+.06)*3.;
   if(anim==7&&(limb==8||limb==9))rx(p,n,.5,0.,1.5);
   if(anim==7&&limb>=6&&limb<=9)rx(p,n,.9,0.,-1.5);
   if(limb>=6&&limb<=9)rx(p,n,.9,0.,civilianWalk?walkHip:(limb%2==0?s:-s)*-amp);
   if(limb>=2&&limb<=5){
    bool right=limb==3||limb==5;
    float elbow=(hands||cleaning||eating||reading)?reach:anim==3||army||anim==11?-1.1:anim==9?-1.15:anim==10?-.7-.5*sin(u_clock*6.+float(seed)):talk>0.?-.78-.34*sin(speechTime*4.1+float(limb)*2.2):-.22-run*1.25-max(0.,(right?s:-s))*.3;
    float shoulder=(hands||cleaning||eating||reading)?-.35-.16*gesture*(right?-1.:1.):army||anim==11?-.55:anim==9?-1.15:anim==10?-.75-.45*sin(u_clock*6.+float(seed)):talk>0.?-.25-.19*sin(speechTime*3.3+float(limb)*1.9): (civilianWalk?-walkHip*.80:(right?-s:s)*amp*(.62+run*.35))+.03*sin(stand+float(limb)*2.6)*(1.-gait);
    float roll=0.;
    if(act==2){elbow=mix(elbow,right?-1.36:-1.27+.13*sin(u_poseTime*7.),amount);shoulder=mix(shoulder,right?-.53:-.48,amount);roll=(right?-.34:.72)*amount;}
    if(act==3&&right){elbow=mix(elbow,-.60-.35*sin(progress*21.),amount);shoulder=mix(shoulder,-2.0,amount);roll=(-.5+.22*sin(progress*21.))*amount;}
    if(act==5){elbow=mix(elbow,-1.2,amount);shoulder=mix(shoulder,-.38,amount);roll=(right?.65:-.65)*amount;}
    if(act==6&&right){elbow=mix(elbow,-1.66+.15*sin(progress*19.),amount);shoulder=mix(shoulder,-1.5,amount);roll=.48*amount;}
    if(act==7){elbow=mix(elbow,-.18,amount);shoulder=mix(shoulder,-2.74,amount);roll=(right?-.28:.28)*amount;}
    if((act==8||act==9)&&right){elbow=mix(elbow,-1.8,amount);shoulder=mix(shoulder,-1.01,amount);roll=.4*amount;}
    if(act==10&&!right){elbow=mix(elbow,-1.35,amount);shoulder=mix(shoulder,-.62,amount);roll=.56*amount;}
    if(talk>0.)roll+=(right?.18:-.18)*sin(speechTime*2.);
    if(limb>=4)rx(p,n,1.14,0.,elbow);
    rx(p,n,1.4,0.,shoulder);
    if(abs(roll)>.001)rz(p,n,right?.222:-.222,1.4,roll);
   }
   // True facial changes affect the actual eyes, lips and brow geometry.
   if(limb==1&&!down){
    float blinkT=mod(u_poseTime+float(seed)*.173,3.5+r1(seed,8u)*2.8);
    float blink=1.-smoothstep(.025,.115,abs(blinkT-.2));
    if(slot==17||slot==18)p.y=1.676+(p.y-1.676)*mix(1.,.10,blink);
    float happy=clamp((joy-.4)*1.6,0.,1.),sad=clamp((.48-joy)*1.8,0.,1.);
    float smile=clamp(happy*.65+float(act==3||act==4)*amount*.45+talk*.22-sad*.8,-1.,1.);
    if(slot==15){
      float opening=.85+talk*(.8+.7*abs(sin(u_poseTime*8.))) + (act==8?amount*5.2:act==9?amount*2.:0.);
      p.y=1.592+(p.y-1.592)*opening+.016*smile*abs(p.x)/.022;
    }
    if(slot==19)p.y+=.012*sad*(1.-abs(p.x)/.053)+.013*amount*float(act==5||act==3)-.008*(1.-energy);
   }
   // Body and head yaw are independent. Head movement is bounded and
   // smooth, including sitting, talking, checking a phone or looking about.
   if(!down&&!droplet){
    float tw=walk?s*(limb==0&&p.y<1.03?-.07:.1)*(1.+run):talk*.08*sin(stand*1.7);
    if(limb>5)tw=0.;
    if(limb==1){
      tw=.10*sin(stand*.75)+.10*sin(stand*.31);
      if(act==1)tw+=.88*amount*sin(progress*6.283);
      if(act==2)tw=mix(tw,.22,amount);if(act==10)tw=mix(tw,-.3,amount);
      if(act==12)tw+=.48*amount*sin(progress*19.);
      if(talk>0.)tw+=.12*sin(speechTime*2.7);if(listen>0.)tw*=.35;tw+=indoorGaze;
      if(civilianWalk)tw+=clamp((a_motion.y-a_motion.x)*.52,-.30,.30)*gait;
      float pitch=(act==2||act==10)?.43*amount:act==4?.26*amount*sin(progress*16.):act==8?-.34*amount:act==9||act==11?.31*amount:0.;
      rx(p,n,1.51,0.,pitch+.075*talk*sin(speechTime*5.)+listen*.14*pow(max(0.,sin(speechTime*1.7)),4.));
    }
    float a=cos(tw),b=sin(tw);p.xz=vec2(p.x*a+p.z*b,p.z*a-p.x*b);n.xz=vec2(n.x*a+n.z*b,n.z*a-n.x*b);
   }
   if((anim==10||cleaning||act==11)&&limb<6)rx(p,n,.9,0.,cleaning?.22+.14*gesture:act==11?.22*amount:.38);
  }else if(limb==6||limb==7)rx(p,n,.9,0.,civilianWalk?walkHip:(limb==6?s:-s)*-amp);
  if(droplet){float t=clamp((progress-.49)/.35,0.,1.);p+=vec3(.035,1.55*(1.-t*t)+.015,.16+t*.87);}
  else{
   p.y+=walk?gait*(civilianWalk?abs(cos(ph))*.012-.012:abs(cos(ph))*(.026+run*.03)-.01):p.y>1.?sin(u_clock*1.6+float(seed))*.004:0.;
   if(walk)p.x+=s*-.014*p.y;else if(anim==0&&limb<6)p.x+=sin(stand*.5)*.014*p.y;
   if(run>0.)rx(p,n,.9,0.,limb<6||limb>9?.2*gait:0.);
  }
  float h=child?.68:(fem?.94:1.)*(.96+r1(seed,9u)*.09);p*=h;
  if(child&&limb==1)p.xz*=1.12;
  p*=u_big;
  // Anchor the hip at the actual seat height after character scaling. A child
  // must sit ON the chair, not sink by the adult vertical displacement.
  if(anim==7)p.y+=(.46-.9*h)*u_big;
  if(down){p=vec3(p.x,p.z+.14+(held?.78:0.),-p.y+.9);n=vec3(n.x,n.z,-n.y);}
  vec3 skin=mix(vec3(.93,.76,.64),vec3(.55,.38,.28),r1(seed,1u)*r1(seed,1u));
  vec3 hair=mix(vec3(.13,.09,.07),vec3(.62,.45,.24),r1(seed,2u)*r1(seed,2u));
  float t=r1(seed,3u)*6.283;vec3 top=.5+.27*cos(t+vec3(0,2.1,4.2));if(r1(seed,4u)>.6)top=vec3(.25+.6*r1(seed,5u));
  vec3 tr=mix(vec3(.16,.19,.27),vec3(.45,.40,.33),r1(seed,6u));
  if(army){top=u_uniform[int(ctry)];tr=top*.8;hair=top*.7;}
  if(duty){int d=int(ctry);
   top=d==0?vec3(.13,.14,.19):d<3?vec3(.75,.08,.06):d==3?vec3(.06,.09,.2):d==9?vec3(.05):vec3(.95,.42,.05);
   tr=d==0?vec3(.13,.14,.19):d<3?vec3(.7,.08,.06):d==3?vec3(.06,.08,.16):d==9?vec3(.05):vec3(.12,.17,.28);
   hair=d==0?vec3(.85,.68,.08):d>3&&d!=9?vec3(.92,.9,.82):d==3?vec3(.05,.07,.15):hair;
   if(slot==1&&d!=1&&d!=2&&d!=9){p.xz*=1.14;p.y+=.02;}
   if((d==0||d>3&&d!=9)&&slot==2&&a_p.y>1.13&&a_p.y<1.24)top=vec3(.85,.87,.6);}
  v_c=slot==0?skin:slot==1||slot==11?hair:slot==12?mix(tr,top.zxy,.55)*.9:slot==13?mix(top.yzx*.55,vec3(.12,.14,.18),r1(seed,17u)):slot==14||slot==16?.14+.5*r1(seed,18u)*(.5+.5*cos(t*1.7+vec3(0,2.1,4.2))):slot==15?skin*vec3(.78,.5,.48):slot==10||slot==18?vec3(.88):slot==17?vec3(.045,.04,.035):slot==19?hair:slot==20?vec3(.08,.10,.12):slot==21?vec3(.38,.67,.88):slot==22?vec3(.74,.81,.86):slot==2?top:slot==3?tr:slot==4?vec3(.15,.12,.1):slot==5?vec3(.08):vec3(.2);
  if(slot==21)v_glow=.48;
 }else if(u_class==2){
  float t=r1(seed,3u);v_c=slot==2?(t<.25?vec3(.86):t<.45?vec3(.13,.14,.16):t<.6?vec3(.5,.53,.56):t<.72?vec3(.62,.13,.11):t<.84?vec3(.14,.27,.5):t<.93?vec3(.24,.38,.27):vec3(.8,.6,.2)):slot==5?vec3(.07):slot==6?vec3(.10,.13,.16):slot==7?vec3(1.,.95,.8):vec3(.7,.06,.04);
  if(slot==7&&anim!=0)v_glow=u_nightV*5.;if(slot==8&&anim!=0)v_glow=u_nightV*2.;
 }else{v_c=slot==2?u_uniform[int(ctry)]*.85:slot==9?vec3(.22,.24,.2):vec3(.09);}
 float c=cos(ang),s=sin(ang);p.xz=vec2(p.x*c+p.z*s,-p.x*s+p.z*c);n.xz=vec2(n.x*c+n.z*s,-n.x*s+n.z*c);
 v_n=n;v_p=vec3(w.x,y,w.y)+p;gl_Position=u_vp*vec4(v_p,1.);}`;

/** Trees, lamps, debris and projectiles: one instance = position+yaw, scale+pitch, colour. */
export const PROP_VS = `
layout(location=0) in vec3 a_p;layout(location=1) in vec3 a_n;layout(location=2) in vec2 a_tag;
layout(location=3) in vec4 a_pos;layout(location=4) in vec4 a_scale;layout(location=5) in vec4 a_col;
uniform mat4 u_vp;uniform float u_clock,u_nightV;uniform int u_wind;
out vec3 v_p;out vec3 v_n;out vec3 v_c;flat out float v_glow;
${WORLD}${SIGNAL_GLSL}
void main(){vec3 p=a_p,n=a_n;int slot=int(a_tag.x+.5);v_glow=0.;
 if(int(a_tag.y+.5)==12){float g=u_clock*40.;p.xy=mat2(cos(g),sin(g),-sin(g),cos(g))*p.xy;}
 p*=a_scale.xyz;
 float c=cos(a_scale.w),s=sin(a_scale.w);p.yz=vec2(p.y*c-p.z*s,p.y*s+p.z*c);n.yz=vec2(n.y*c-n.z*s,n.y*s+n.z*c);
 c=cos(a_pos.w);s=sin(a_pos.w);p.xz=vec2(p.x*c+p.z*s,-p.x*s+p.z*c);n.xz=vec2(n.x*c+n.z*s,-n.x*s+n.z*c);
 if(u_wind==1&&slot==1){float k=p.y*.02;p.x+=sin(u_clock*1.3+a_pos.x*.3+p.y)*k;p.z+=cos(u_clock*1.1+a_pos.z*.3)*k;}
 v_c=u_wind==1?(slot==0?vec3(.36,.26,.19):a_col.rgb*(.75+.25*clamp(p.y*.25,0.,1.))):slot==2?a_col.rgb:slot==10?vec3(.85):slot==9?vec3(.27,.29,.31):slot==7?vec3(1.,.8,.5):vec3(.1);
 if(slot==13)v_c=vec3(.08,.18,.25);
 if(slot==14)v_c=vec3(.93,.02,.025);
 if(slot==15||slot==16){v_c=slot==15?vec3(.06,.25,.8):vec3(.9,.42,.03);if(a_col.a>1.5)v_glow=step(.0,sin(u_clock*13.+a_p.x*3.))*3.5;}
 if(slot==17)v_c=vec3(.82,.8,.1);if(slot==18)v_c=vec3(.6,.05,.04);
 if(slot>=19&&slot<=23){
  uint t=signalPhase(ivec2(floor(a_pos.xz/${CELL}.)));
  bool walk=walkSignal(t);
  bool signalOn=slot<=21?carSignal(t,abs(s)>.5)==slot-19:slot==23?walk:!walk;
  vec3 lens=slot==19||slot==22?vec3(.98,.045,.025):slot==20?vec3(1.,.58,.035):vec3(.035,.95,.24);
  v_c=lens*(signalOn?1.:.14);if(signalOn)v_glow=2.9;
 }
 if(slot==7&&a_col.a>.5&&(a_col.a<1.5||(street(ivec2(a_pos.xz/${CELL}.))&32u)!=0u))v_glow=u_nightV*6.;
 v_n=n;v_p=a_pos.xyz+p;gl_Position=u_vp*vec4(v_p,1.);}`;

export const EMPTY_FS = `void main(){}`;

export const SKY_VS = `out vec2 v;void main(){v=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);gl_Position=vec4(v,.99999,1.);}`;
export const SKY_FS = `
in vec2 v;out vec4 o;uniform vec3 u_right,u_up,u_fwd,u_solarDir,u_lunarDir,u_solarCol;
${NOISE}${LIGHT}
void main(){vec3 d=normalize(u_fwd+u_right*v.x+u_up*v.y);
 float y=max(d.y,0.);vec3 c=mix(u_fogCol,u_skyCol*1.15,pow(y,.55));
 // Atmospheric twilight persists below the horizon, but the solar
 // disc itself must never be mistaken for the moon or its light.
 float s=max(dot(d,u_solarDir),0.);
 float solarVisible=smoothstep(-.018,.02,u_solarDir.y)*smoothstep(-.012,.004,d.y);
 float halo=smoothstep(-.17,.15,u_solarDir.y);
 c+=u_solarCol*(pow(s,1250.)*10.*solarVisible+pow(s,12.)*.16*halo);
 float m=dot(d,u_lunarDir);
 if(u_night>.015&&u_lunarDir.y>-.025&&d.y>.0){
  float lunarVisible=smoothstep(-.015,.055,u_lunarDir.y)*u_night;
  c+=vec3(.19,.27,.45)*pow(max(m,0.),70.)*.16*lunarVisible;
  if(m>.99924){
   float disc=smoothstep(.99924,.99945,m);
   vec3 axis=normalize(cross(vec3(0.,1.,0.),u_lunarDir));
   vec2 p=vec2(dot(d,axis),dot(d,cross(u_lunarDir,axis)))*27.;
   float maria=ns(p*4.+vec2(17.,36.));
   float rim=smoothstep(.0,.001,max(0.,m-.99924));
   c+=mix(vec3(.33,.37,.43),vec3(.71,.76,.83),maria)*disc*(.76+.24*rim)*lunarVisible;
  }
 }
 if(d.y>.02){
  vec2 p=d.xz/(d.y+.12)*2.2+vec2(u_time*.006,u_time*.002);
  float k=ns(p)*.5+ns(p*2.1+4.)*.28+ns(p*4.3)*.15+ns(p*9.)*.07;
  k=smoothstep(.47,.76,k)*smoothstep(.02,.2,d.y);
  // Clouds shade the brighter sunward side, retain cool grey bases,
  // and tint naturally with the dawn/sunset horizon.
  vec3 cloud=mix(u_skyCol*.63+u_fogCol*.29,u_skyCol*.91+u_solarCol*.20*halo,1.-k*.65);
  if(u_night>.02){
   vec2 g=d.xz/(d.y+.3)*90.;float t=h21(floor(g));vec2 f=fract(g)-.5;
   float star=step(.9962,t)*(1.-smoothstep(.075,.28,length(f)))*u_night*smoothstep(.03,.22,d.y);
   c+=mix(vec3(.68,.78,1.),vec3(1.,.87,.70),fract(t*317.))*star*(1.-smoothstep(.9989,.99924,m));
  }
  c=mix(c,cloud,k*.82);
 }
 c=c*(1.+c*.12)/(1.+c*.55);o=vec4(pow(c*1.32,vec3(1./2.2)),1.);}`;

/** Particles move along closed-form paths, so a live particle costs no CPU time at all. */
export const PARTICLE_VS = `
layout(location=0) in vec4 a_pos;layout(location=1) in vec4 a_vel;layout(location=2) in vec4 a_look;
uniform mat4 u_vp;uniform vec3 u_right,u_up;uniform float u_clock;
out vec2 v_uv;flat out float v_t;flat out int v_kind;flat out float v_seed;out vec3 v_p;
void main(){float age=u_clock-a_pos.w,life=a_vel.w,t=age/life;int kind=int(a_look.y);
 if(t<0.||t>=1.){gl_Position=vec4(2,2,2,1);return;}
 vec2 q=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.;
 float drag=kind==0||kind==1||kind==3?2.2:kind==5?0.:.35;
 vec3 p=a_pos.xyz+(drag>0.?a_vel.xyz*(1.-exp(-drag*age))/drag:a_vel.xyz*age);
 float g=kind==2||kind==4?-9.8:kind==1?1.1:kind==6?.6:0.;p.y+=g*age*age*.5;
 if(kind==1||kind==6)p.x+=age*1.1;
 if(kind==2||kind==4)p.y=max(p.y,a_look.z);
 float grow=kind==0?1.+t*.9:kind==1||kind==3||kind==6?1.+t*2.6:1.;float sz=a_look.x*grow;
 v_uv=q;v_t=t;v_kind=kind;v_seed=a_look.w;v_p=p;
 vec3 r=u_right,u=u_up;
 if(kind==7){u*=1.58;r*=1.-.48*t;p.x+=.28*sin(age*5.+a_look.w*13.)*t;}
 if(kind==5){vec3 d=normalize(a_vel.xyz);u=d*18.;r=normalize(cross(d,cross(u_right,u_up)))*.6;}
 if(kind==4){float a=age*9.+a_look.w*6.;r=u_right*cos(a)+u_up*sin(a);u=u_up*cos(a*1.7);}
 gl_Position=u_vp*vec4(p+(r*q.x+u*q.y)*sz,1.);}`;
export const PARTICLE_FS = `
in vec2 v_uv;flat in float v_t;flat in int v_kind;flat in float v_seed;in vec3 v_p;out vec4 o;
uniform vec3 u_ambient;
float h(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+1.),f.x),f.y);}
void main(){vec2 u=v_uv;float r=length(u);
 float d=smoothstep(1.,.25,r+vn(u*2.3+v_seed*50.)*.55-.12);vec3 c;float a;
 if(v_kind==7){
  float rise=u.y*.5+.5;
  vec2 flow=u*vec2(3.6,2.)+vec2(v_seed*43.,-v_t*5.);
  float turbulence=vn(flow)*.65+vn(flow*2.7)*.35;
  float edge=length(vec2((u.x+.32*(turbulence-.5))*(.75+rise),u.y))+.72*(turbulence-.5);
  float heat=clamp(1.-edge*.85-v_t*.53-.23*rise,0.,1.);
  a=(1.-smoothstep(.55,.98,edge))*(1.-smoothstep(.44,1.,v_t))*smoothstep(0.,.09,v_t);
  c=mix(vec3(1.,.082,.006),vec3(1.65,.72,.055),smoothstep(.08,.48,heat));
  c=mix(c,vec3(1.8,1.52,.79),smoothstep(.43,.74,heat));
  o=vec4(c*a,a*.86);return;
 }
 if(v_kind==0){a=d*(1.-v_t);c=mix(vec3(1.6,1.1,.45),vec3(1.3,.32,.06),v_t+r*.4)*a;o=vec4(c,a*.35);return;}
 if(v_kind==1){a=d*.62*(1.-v_t)*smoothstep(0.,.08,v_t);c=mix(vec3(.10,.095,.09),vec3(.3),v_t)*u_ambient;}
 else if(v_kind==3){a=d*.6*(1.-v_t);c=vec3(.52,.47,.4)*u_ambient;}
 else if(v_kind==6){a=d*.34*(1.-v_t)*smoothstep(0.,.1,v_t);c=vec3(.92)*u_ambient;}
 else if(v_kind==2){a=smoothstep(1.,.3,r)*(1.-v_t);o=vec4(vec3(1.5,.75,.25)*a,a*.2);return;}
 else if(v_kind==4){a=(1.-smoothstep(.7,1.,v_t))*.85*step(abs(v_uv.x)+abs(v_uv.y)*.6,.8);c=vec3(.75,.88,.95)*u_ambient;}
 else{a=(1.-abs(v_uv.x))*(1.-v_t);o=vec4(vec3(1.7,1.3,.5)*a,a*.3);return;}
 o=vec4(pow(c,vec3(.6))*a,a);}`;

/** Turns the small picture into pixel art: few shades per colour, dark contours, hard pixels. */
export const BLIT_FS = `
out vec4 o;uniform sampler2D u_src,u_depth;uniform vec2 u_shift;uniform float u_size,u_density,u_depthRange;
float at(ivec2 p){return texelFetch(u_depth,p,0).r*u_depthRange;}
void main(){ivec2 p=ivec2(floor((gl_FragCoord.xy+u_shift)/u_size))+1;vec3 c=texelFetch(u_src,p,0).rgb;
 float d=at(p),l=at(p+ivec2(-1,0)),r=at(p+ivec2(1,0)),b=at(p+ivec2(0,-1)),t=at(p+ivec2(0,1));
 // Second difference: slopes and flat ground give nothing, only steps between things do.
 float step_=max(2.*d-l-r,2.*d-b-t);
 float line=smoothstep(.35+.5/u_density,.9+1.1/u_density,step_)*(u_density<1.?.25:.5);
 float y=dot(c,vec3(.299,.587,.114));c=max(mix(vec3(y),c,1.32),0.);
 float g=max(c.r,max(c.g,c.b));
 c*=(floor(g*11.+.5)/11.)/max(g,.001);
 c*=1.-line;o=vec4(c,1.);}`;
