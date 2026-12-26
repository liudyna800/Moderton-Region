import { CELL } from './protocol';
/** World data shared by every 3D material. */
export const WORLD = `
uniform highp usampler2D u_cells;uniform sampler2D u_heights;uniform float u_n;
float vh(ivec2 p){return texelFetch(u_heights,clamp(p,ivec2(0),ivec2(int(u_n))),0).r;}
float ground(vec2 w){vec2 g=clamp(w/${CELL}.,vec2(0),vec2(u_n-.001));ivec2 i=ivec2(g);vec2 f=g-vec2(i);
 float a=vh(i),b=vh(i+ivec2(1,0)),c=vh(i+ivec2(0,1)),d=vh(i+1);
 return f.x>=f.y?a+(b-a)*f.x+(d-b)*f.y:a+(d-c)*f.x+(c-a)*f.y;}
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
uniform float u_politics;uniform vec3 u_country[64];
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
 return c*(.82+.36*fine);}
void main(){
 vec2 w=v_p.xz;ivec2 c=ivec2(floor(w/${CELL}.));uvec4 d=cell(c);uint f=d.g;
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
  vec2 q=w-(vec2(c)+.5)*${CELL}.;vec2 a=abs(q);
  bool N=(f&1u)!=0u,E=(f&2u)!=0u,S=(f&4u)!=0u,W=(f&8u)!=0u;
  bool road=a.x<3.6&&a.y<3.6||a.x<3.6&&(q.y<0.?N:S)||a.y<3.6&&(q.x>0.?E:W);
  int arms=int(N)+int(E)+int(S)+int(W);
  if(road){alb=vec3(.085,.088,.095)*(.85+.3*ns(w*2.3))*(.92+.16*h21(floor(w*9.)));
   if(dist<420.){
    bool ns_=N&&S&&!E&&!W,ew=E&&W&&!N&&!S;
    float mid=ns_?a.x:ew?a.y:9.,along=ns_?w.y:w.x;
    if(mid<.075&&fract(along/4.)<.55)alb=vec3(.62);
    if(arms>=3){vec2 s=q.x*q.x>q.y*q.y?q.xy:q.yx;bool arm=abs(q.x)>abs(q.y)?(q.x>0.?E:W):(q.y<0.?N:S);
     if(arm&&abs(s.x)>3.8&&abs(s.x)<5.4&&abs(s.y)<3.4&&fract(s.y*1.05+.25)<.5)alb=vec3(.6);}
   }
  }else{vec2 t=fract(w*1.2);alb=vec3(.40,.385,.36)*(.9+.2*h21(floor(w*1.2)));
   if(dist<140.&&min(t.x,t.y)<.05)alb*=.78;
   float edge=min(abs(a.x-3.6),abs(a.y-3.6));if(edge<.13)alb=vec3(.5,.49,.46);}
  if(u_night>.02&&(f&32u)!=0u){vec2 l=q-vec2(3.,3.)*((c.x+c.y)%2==0?1.:-1.);glow=alb*vec3(1.,.72,.38)*2.6*u_night/(1.+dot(l,l)*.13);}
 }else if((f&64u)!=0u&&k!=10u&&k!=8u){vec2 q=abs(w-(vec2(c)+.5)*${CELL}.);alb=mix(alb,vec3(.33,.32,.29)*(.9+.2*ns(w*3.)),.5);}
 if(d.a>8u){float r=float(d.a)/255.;alb=mix(alb,vec3(.30,.33,.10),r*.6);glow+=vec3(.05,.16,.02)*r*u_night;}
 if(u_politics>0.&&d.b>0u){alb=mix(alb,u_country[int(d.b-1u)%64],u_politics*.55);}
 float wet=smoothstep(.55,-.1,v_p.y);alb*=1.-wet*.45;
 o=vec4(finish(lit(alb,v_p,n,1.)+glow,v_p),1.);}`;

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
uniform mat4 u_vp;out vec3 v_p;out vec3 v_n;out vec3 v_c;out vec2 v_uv;flat out int v_mat;flat out int v_dmg;flat out uint v_slot;
void main(){v_p=a_p;v_n=a_n.xyz;v_c=a_c.rgb;v_uv=a_uv;v_mat=int(a_c.a*255.+.5);v_dmg=int(a_n.w*127.+.5);v_slot=a_slot;gl_Position=u_vp*vec4(a_p,1.);}`;
export const BUILDING_FS = `
in vec3 v_p;in vec3 v_n;in vec3 v_c;in vec2 v_uv;flat in int v_mat;flat in int v_dmg;flat in uint v_slot;out vec4 o;
uniform highp usampler2D u_flags;uniform ivec4 u_open;
${NOISE}${LIGHT}
float crack(vec2 f,vec2 lo,vec2 hi,vec2 id,float seed){vec2 s=(f-(lo+hi)*.5)/(hi-lo)*2.-(vec2(h21(id+seed),h21(id+seed+4.))-.5);float a=atan(s.y,s.x)*1.6+ns(s*3.+seed*40.)*.7,l=length(s);
 float ray=abs(fract(a+seed)-.5)*l,ring=abs(fract(l*2.4+floor(a+seed)*.37)-.5),w=max(fwidth(l)*1.2,.02);
 return max(1.-smoothstep(w*.4,w*1.2,ray),(1.-smoothstep(w*.6,w*2.,ring))*.6*step(l,1.1));}
vec3 cover(vec2 f,vec2 lo,vec2 hi,float seed){vec2 s=(f-lo)/(hi-lo);
 if(seed>.4){float gx=s.x*3.,grain=ns(vec2(gx,s.y*26.)+seed*50.);return vec3(.46,.31,.16)*(.72+.45*grain)*(.85+.3*h21(vec2(floor(gx),seed)))*smoothstep(0.,.05,min(fract(gx),1.-fract(gx)));}
 float fold=ns(s*vec2(5.,3.)+seed*30.),tape=step(min(min(s.x,1.-s.x),min(s.y,1.-s.y)),.05);return mix(mix(vec3(.42,.47,.5),vec3(.68,.72,.74),fold),vec3(.5,.42,.2),tape);}
bool shard(vec2 f,vec2 lo,vec2 hi,float seed){vec2 s=(f-(lo+hi)*.5)/(hi-lo)*2.;float a=atan(s.y,s.x);return max(abs(s.x),abs(s.y))>.45+.5*h21(vec2(floor(a*4.),seed*99.));}
void main(){
 bool opened=any(equal(ivec4(int(v_slot)),u_open));
 // From the rooms the outer shell is only in the way.
 if(opened&&v_mat<12&&!gl_FrontFacing)discard;
 uint fl=texelFetch(u_flags,ivec2(int(v_slot&1023u),int(v_slot>>10)),0).r;
 bool power=(fl&1u)!=0u;float busy=float(fl>>4)/15.;
 vec3 n=normalize(v_n);vec3 alb=pow(v_c,vec3(2.2));float ao=1.,rough=1.;vec3 glow=vec3(0);
 float dist=length(v_p-u_eye);
 vec2 q=abs(n.y)>.5?v_p.xz:vec2(abs(n.x)>.5?v_p.z:v_p.x,v_p.y);
 int wear=(v_dmg>>2)&3,pane=v_dmg&3;bool broken=pane==2;
 vec3 v=normalize(v_p-u_eye);
 if(v_mat==15){int type=v_dmg>>2;vec2 id=floor(v_uv),f=fract(v_uv);
  vec2 lo=type==0?vec2(.24,.3):type==1?vec2(.03,.05):vec2(.06,.12),hi=type==0?vec2(.76,.82):type==1?vec2(.97,.93):vec2(.94,.76);
  if(any(lessThan(f,lo))||any(greaterThan(f,hi)))discard;
  float seed=h21(id+float(v_slot)*1.37+n.xz*9.);vec3 c=(u_skyCol+u_sunCol*.2)*.55;
  if(pane==1){if(crack(f,lo,hi,id,seed)<.4)discard;}
  else if(pane==2){if(!shard(f,lo,hi,seed)||h21(floor(gl_FragCoord.xy))>.35)discard;}
  else c=cover(f,lo,hi,seed)*(u_skyCol*.4+(power?vec3(.5,.43,.32):vec3(.02)));
  o=vec4(finish(c,v_p),1.);return;}
 if(v_mat>=12){
  if(v_mat==13){float row=floor(v_p.x/.16);alb*=(.78+.3*h21(vec2(row,floor(v_p.z/1.3+h21(vec2(row))*3.))))*(.88+.2*ns(vec2(v_p.x*14.,v_p.z*1.6)))*smoothstep(0.,.06,min(fract(v_p.x/.16),1.-fract(v_p.x/.16))+.03);}
  else if(v_mat==14){vec2 t=v_p.xz/.45;alb*=(.92+.1*h21(floor(t)))*mix(.72,1.,smoothstep(0.,.035,min(min(fract(t.x),1.-fract(t.x)),min(fract(t.y),1.-fract(t.y)))));}
  else alb*=.95+.07*ns(q*3.);
  vec3 to=vec3(v_uv.x,1.7,v_uv.y);float reach=dot(v_uv,v_uv);
  vec3 l=mix(u_groundCol,u_skyCol,.55)*(.42+.12*n.x+.08*n.z);
  float day=1.-u_night;
  if(power)l+=vec3(1.,.84,.62)*mix(.95,.5,day)*(max(dot(n,normalize(to)),0.)*.75+.4)/(1.+reach*.13);
  for(int k=0;k<6;k++){vec3 w=u_flash[k].xyz-v_p;float r=u_flash[k].w;if(r>0.)l+=vec3(1.,.55,.22)*r*r*.5/(dot(w,w)+r*2.);}
  vec3 c=alb*l;if(power&&v_mat==16)c=alb*(.75+.25*step(.3,fract(v_p.y*9.)));if(power&&v_mat==17)c=alb*1.7;
  o=vec4(finish(c,v_p),1.);return;}
 if(v_mat==0||v_mat==7||v_mat==8){
  vec2 id=floor(v_uv),f=fract(v_uv);
  vec2 lo=v_mat==0?vec2(.24,.3):v_mat==7?vec2(.03,.05):vec2(.06,.12),hi=v_mat==0?vec2(.76,.82):v_mat==7?vec2(.97,.93):vec2(.94,.76);
  vec2 aa=min(fwidth(v_uv)*.7,vec2(.12));
  vec2 m=smoothstep(lo-aa,lo+aa,f)*(1.-smoothstep(hi-aa,hi+aa,f));float win=m.x*m.y;
  alb*=.93+.1*ns(q*.8);
  if(v_mat==0){alb*=1.-.10*smoothstep(.035,.0,f.y)-.05*smoothstep(.02,.0,abs(f.x-.5)-.49);
   if(dist<160.){vec2 fr=smoothstep(lo-.045,lo-.03,f)*(1.-smoothstep(hi+.03,hi+.045,f));alb=mix(alb,vec3(.72),fr.x*fr.y*.8);
    float sill=step(lo.x-.05,f.x)*step(f.x,hi.x+.05)*step(lo.y-.075,f.y)*step(f.y,lo.y-.03);alb=mix(alb,vec3(.55),sill);}}
  float seed=h21(id+float(v_slot)*1.37+n.xz*9.);
  // Room behind the glass, traced as a box.
  vec3 room=vec3(.05,.055,.06);
  if(win>0.&&dist<130.){
   vec3 tx=abs(n.x)>.5?vec3(0,0,1):vec3(1,0,0);float du=dot(v,tx)/3.1,dv=v.y/3.,dn=max(-dot(v,n),.05)/3.2;
   vec2 p0=f;float tb=1./dn;float tu=(du>0.?1.-p0.x:p0.x)/max(abs(du),1e-4),tv=(dv>0.?1.-p0.y:p0.y)/max(abs(dv),1e-4);
   float t=min(tb,min(tu,tv));
   vec3 wall=.35+.25*vec3(h21(id+3.),h21(id+5.),h21(id+8.));
   room=t==tb?wall:t==tv?(dv>0.?vec3(.6):vec3(.28,.2,.13)):wall*.8;room*=.13+.12*(1.-t*dn);}
  float curtain=v_mat==0&&seed>.55?step(.32+seed*.2,abs(f.x-.5)*2.)*.7:0.;
  room=mix(room,vec3(.32,.29,.25)*.35,curtain);
  bool on=power&&u_night>.05&&fract(seed*7.3)<busy*.75+(v_mat==8?.5:.04);
  vec3 lamp=mix(vec3(1.,.66,.3),vec3(.75,.85,1.),step(.8,seed));
  vec3 glass=room*(u_skyCol*1.4+.2)+(on?(room*7.+.22)*lamp*u_night*1.5:vec3(0));
  float fr=.06+.94*pow(1.-max(-dot(v,n),0.),4.);
  vec3 r=reflect(v,n);
  vec3 sky=mix(u_fogCol,u_skyCol*1.3,clamp(r.y*1.4+.1,0.,1.));sky+=u_sunCol*pow(max(dot(r,u_sunDir),0.),90.)*2.;
  if(v_mat==7)glass=mix(glass,alb*(u_skyCol+u_sunCol*.3)*.6,.45);
  if(broken){if(!shard(f,lo,hi,seed))glass=room*.35*u_skyCol;else glass=mix(glass,sky,.35);}
  else glass=mix(glass,sky,clamp(fr*1.5+.08,0.,.85));
  if(pane==1)glass=mix(glass,vec3(.75,.8,.82)*(u_skyCol+u_sunCol*.3),crack(f,lo,hi,id,seed)*.55);
  if(pane==3){glass=lit(cover(f,lo,hi,seed),v_p,n,1.);if(on&&seed<=.4)glass+=lamp*.12*u_night;}
  vec3 mull=v_mat==0&&dist<90.?vec3(step(abs(f.x-.5),.012)):vec3(0);
  if(mull.x>0.&&win>0.&&pane<2){win*=.0;alb=vec3(.7);}
  vec3 base=lit(alb,v_p,n,1.);
  if(wear>0){float s=ns(q*.9+float(v_slot))*.6+ns(q*2.7)*.4;float w=smoothstep(1.-float(wear)*.24,1.02-float(wear)*.2,s+.25);base*=mix(1.,.28,w);}
  base=mix(base,glass,win);
  o=vec4(finish(base+glow,v_p),1.);return;}
 if(v_mat==1)alb=mix(vec3(.20,.20,.205),alb*.5,.3)*(.8+.4*ns(q*.9));
 else if(v_mat==2){float r=fract(v_uv.y*2.6);alb*=.72+.28*smoothstep(0.,.35,r)+.16*(h21(floor(vec2(v_uv.x*2.2,v_uv.y*2.6)))-.5);}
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
layout(location=3) in vec4 a_move;layout(location=4) in uvec2 a_info;layout(location=5) in float a_y;uniform float u_lamp,u_big;
uniform mat4 u_vp;uniform float u_alpha,u_clock;uniform int u_class;uniform uint u_hide;uniform float u_nightV;uniform vec3 u_uniform[64];
out vec3 v_p;out vec3 v_n;out vec3 v_c;flat out float v_glow;
${WORLD}
float r1(uint s,uint k){uint h=(s+k*97u)*0x9E3779B1u;h^=h>>15;h*=0x85EBCA77u;h^=h>>13;return float(h&1023u)/1023.;}
void rx(inout vec3 p,inout vec3 n,float y,float z,float a){float c=cos(a),s=sin(a);p.yz-=vec2(y,z);p.yz=vec2(p.y*c-p.z*s,p.y*s+p.z*c)+vec2(y,z);n.yz=vec2(n.y*c-n.z*s,n.y*s+n.z*c);}
void main(){
 uint i=a_info.y,seed=(i>>12)&4095u;int anim=int((i>>8)&15u);uint ctry=(i>>24)&63u;
 bool child=(i&0x40000000u)!=0u,fem=(i&0x80000000u)!=0u;
 if(a_info.x==u_hide){gl_Position=vec4(2,2,2,1);return;}
 vec2 w=mix(a_move.xy,a_move.zw,u_alpha);
 float ang=float(i&255u)/256.*6.2831853;vec3 p=a_p,n=a_n;int slot=int(a_tag.x+.5),limb=int(a_tag.y+.5);
 bool indoors=a_y>-900.;float y=indoors?a_y:ground(w);v_glow=0.;
 bool army=anim==3||anim==6;
 if(u_class<2){
  v_glow=indoors?u_lamp:u_big>1.?.55:0.;
  float moved=distance(a_move.xy,a_move.zw);bool walk=moved>.004&&anim!=4&&anim!=5;
  float run=anim==2?1.:0.,sp=run>0.?11.:8.;
  float ph=u_clock*sp+float(seed);float s=walk?sin(ph):0.,amp=run>0.?.85:.55;
  if(limb==10){if(!army){gl_Position=vec4(2,2,2,1);return;}rx(p,n,1.25,.1,anim==3?0.:.7);}
  if(fem&&slot==1)p.xz*=1.1,p.y=p.y<1.7?p.y-.12:p.y;
  if(u_class==0){
   if(limb==8||limb==9){float k=limb==8?s:-s;rx(p,n,.5,0.,walk?max(0.,-cos(ph)*(limb==8?1.:-1.))*(.7+run*.7):0.);}
   if(anim==7&&(limb==8||limb==9))rx(p,n,.5,0.,1.5);
   if(anim==7&&limb>=6&&limb<=9)rx(p,n,.9,0.,-1.5);
   if(limb>=6&&limb<=9){rx(p,n,.9,0.,(limb%2==0?s:-s)*-amp);}
   if(limb==4||limb==5)rx(p,n,1.14,0.,anim==3||army?-1.1:-.25-run*1.1);
   if(limb>=2&&limb<=5){float k=(limb%2==0?-s:s);rx(p,n,1.4,0.,army?-.55:k*-amp*.8);}
  }else if(limb==6||limb==7)rx(p,n,.9,0.,(limb==6?s:-s)*-amp);
  p.y+=walk?abs(cos(ph))*.035:sin(u_clock*1.6+float(seed))*.004;
  if(run>0.)rx(p,n,0.,0.,.14);
  float h=child?.68:(fem?.94:1.)*(.96+r1(seed,9u)*.09);p*=h;
  if(child&&limb==1)p.xz*=1.12;
  p*=u_big;
  if(anim==7)p.y-=.4;
  if(anim==4||anim==5){p=vec3(p.x,p.z+.14,-p.y+.9);n=vec3(n.x,n.z,-n.y);}
  // Pavements are slightly above the asphalt.
  vec3 skin=mix(vec3(.93,.76,.64),vec3(.55,.38,.28),r1(seed,1u)*r1(seed,1u));
  vec3 hair=mix(vec3(.13,.09,.07),vec3(.62,.45,.24),r1(seed,2u)*r1(seed,2u));
  float t=r1(seed,3u)*6.283;vec3 top=.5+.27*cos(t+vec3(0,2.1,4.2));if(r1(seed,4u)>.6)top=vec3(.25+.6*r1(seed,5u));
  vec3 tr=mix(vec3(.16,.19,.27),vec3(.45,.40,.33),r1(seed,6u));
  if(army){top=u_uniform[int(ctry)];tr=top*.8;hair=top*.7;}
  v_c=slot==0?skin:slot==1?hair:slot==2?top:slot==3?tr:slot==4?vec3(.15,.12,.1):slot==5?vec3(.08):vec3(.2);
 }else if(u_class==2){
  float t=r1(seed,3u);v_c=slot==2?(t<.25?vec3(.86):t<.45?vec3(.13,.14,.16):t<.6?vec3(.5,.53,.56):t<.72?vec3(.62,.13,.11):t<.84?vec3(.14,.27,.5):t<.93?vec3(.24,.38,.27):vec3(.8,.6,.2)):slot==5?vec3(.07):slot==6?vec3(.10,.13,.16):slot==7?vec3(1.,.95,.8):vec3(.7,.06,.04);
  if(slot==7)v_glow=u_nightV*5.;if(slot==8)v_glow=u_nightV*2.;
 }else{v_c=slot==2?u_uniform[int(ctry)]*.85:slot==9?vec3(.22,.24,.2):vec3(.09);}
 float c=cos(ang),s=sin(ang);p.xz=vec2(p.x*c+p.z*s,-p.x*s+p.z*c);n.xz=vec2(n.x*c+n.z*s,-n.x*s+n.z*c);
 v_n=n;v_p=vec3(w.x,y,w.y)+p;gl_Position=u_vp*vec4(v_p,1.);}`;

/** Trees, lamps, debris and projectiles: one instance = position+yaw, scale+pitch, colour. */
export const PROP_VS = `
layout(location=0) in vec3 a_p;layout(location=1) in vec3 a_n;layout(location=2) in vec2 a_tag;
layout(location=3) in vec4 a_pos;layout(location=4) in vec4 a_scale;layout(location=5) in vec4 a_col;
uniform mat4 u_vp;uniform float u_clock,u_nightV;uniform int u_wind;
out vec3 v_p;out vec3 v_n;out vec3 v_c;flat out float v_glow;
void main(){vec3 p=a_p,n=a_n;int slot=int(a_tag.x+.5);v_glow=0.;
 if(int(a_tag.y+.5)==12){float g=u_clock*40.;p.xy=mat2(cos(g),sin(g),-sin(g),cos(g))*p.xy;}
 p*=a_scale.xyz;
 float c=cos(a_scale.w),s=sin(a_scale.w);p.yz=vec2(p.y*c-p.z*s,p.y*s+p.z*c);n.yz=vec2(n.y*c-n.z*s,n.y*s+n.z*c);
 c=cos(a_pos.w);s=sin(a_pos.w);p.xz=vec2(p.x*c+p.z*s,-p.x*s+p.z*c);n.xz=vec2(n.x*c+n.z*s,-n.x*s+n.z*c);
 if(u_wind==1&&slot==1){float k=p.y*.02;p.x+=sin(u_clock*1.3+a_pos.x*.3+p.y)*k;p.z+=cos(u_clock*1.1+a_pos.z*.3)*k;}
 v_c=u_wind==1?(slot==0?vec3(.36,.26,.19):a_col.rgb*(.75+.25*clamp(p.y*.25,0.,1.))):slot==2?a_col.rgb:slot==10?vec3(.85):slot==9?vec3(.27,.29,.31):slot==7?vec3(1.,.8,.5):vec3(.1);
 if(slot==7&&a_col.a>.5)v_glow=u_nightV*6.;
 v_n=n;v_p=a_pos.xyz+p;gl_Position=u_vp*vec4(v_p,1.);}`;

export const EMPTY_FS = `void main(){}`;

export const SKY_VS = `out vec2 v;void main(){v=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);gl_Position=vec4(v,.99999,1.);}`;
export const SKY_FS = `
in vec2 v;out vec4 o;uniform vec3 u_right,u_up,u_fwd;
${NOISE}${LIGHT}
void main(){vec3 d=normalize(u_fwd+u_right*v.x+u_up*v.y);
 float y=max(d.y,0.);vec3 c=mix(u_fogCol,u_skyCol*1.15,pow(y,.55));
 float s=max(dot(d,u_sunDir),0.);c+=u_sunCol*(pow(s,900.)*14.+pow(s,9.)*.13);
 float m=max(dot(d,-u_sunDir),0.);c+=vec3(.75,.8,.9)*smoothstep(.9993,.9996,m)*u_night;
 if(d.y>.02){vec2 p=d.xz/(d.y+.12)*2.2+u_time*.006;float k=ns(p)*.5+ns(p*2.1+4.)*.28+ns(p*4.3)*.15+ns(p*9.)*.07;
  k=smoothstep(.52,.8,k)*smoothstep(.02,.2,d.y);c=mix(c,(u_sunCol*.55+u_skyCol*.9)*(1.05-k*.25),k*.8);
  vec2 g=d.xz/(d.y+.3)*90.;float t=h21(floor(g));c+=vec3(step(.9965,t)*smoothstep(.5,.1,length(fract(g)-.5)))*u_night*(1.-k)*.8;}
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
out vec4 o;uniform sampler2D u_src,u_depth;uniform vec2 u_shift;uniform float u_size,u_density;
float at(ivec2 p){return texelFetch(u_depth,p,0).r*3000.;}
void main(){ivec2 p=ivec2(floor((gl_FragCoord.xy+u_shift)/u_size))+1;vec3 c=texelFetch(u_src,p,0).rgb;
 float d=at(p),l=at(p+ivec2(-1,0)),r=at(p+ivec2(1,0)),b=at(p+ivec2(0,-1)),t=at(p+ivec2(0,1));
 // Second difference: slopes and flat ground give nothing, only steps between things do.
 float step_=max(2.*d-l-r,2.*d-b-t);
 float line=smoothstep(.35+.5/u_density,.9+1.1/u_density,step_)*(u_density<1.?.25:.5);
 float y=dot(c,vec3(.299,.587,.114));c=max(mix(vec3(y),c,1.32),0.);
 float g=max(c.r,max(c.g,c.b));
 c*=(floor(g*11.+.5)/11.)/max(g,.001);
 c*=1.-line;o=vec4(c,1.);}`;
