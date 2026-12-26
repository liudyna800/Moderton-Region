export type GL = WebGL2RenderingContext;

export class Program {
  readonly id: WebGLProgram;
  private readonly at = new Map<string, WebGLUniformLocation | null>();
  constructor(private readonly gl: GL, vs: string, fs: string, defines = '') {
    const head = `#version 300 es\nprecision highp float;precision highp int;precision highp usampler2D;precision highp sampler2D;precision highp sampler2DShadow;\n${defines}\n`;
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, head + src);
      gl.compileShader(s);
      return s;
    };
    const p = gl.createProgram()!;
    const v = compile(gl.VERTEX_SHADER, vs), f = compile(gl.FRAGMENT_SHADER, fs);
    gl.attachShader(p, v);
    gl.attachShader(p, f);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(`Shader: ${gl.getShaderInfoLog(v) || gl.getShaderInfoLog(f) || gl.getProgramInfoLog(p)}`);
    }
    gl.deleteShader(v);
    gl.deleteShader(f);
    this.id = p;
  }
  loc(name: string): WebGLUniformLocation | null {
    let l = this.at.get(name);
    if (l === undefined) this.at.set(name, (l = this.gl.getUniformLocation(this.id, name)));
    return l;
  }
  use(): this { this.gl.useProgram(this.id); return this; }
  f(name: string, ...v: number[]): this {
    const l = this.loc(name);
    if (l) (this.gl as any)[`uniform${v.length}f`](l, ...v);
    return this;
  }
  i(name: string, v: number): this { this.gl.uniform1i(this.loc(name), v); return this; }
  u(name: string, v: number): this { this.gl.uniform1ui(this.loc(name), v); return this; }
  m(name: string, v: Float32Array): this { this.gl.uniformMatrix4fv(this.loc(name), false, v); return this; }
  v4(name: string, v: Float32Array): this { this.gl.uniform4fv(this.loc(name), v); return this; }
}

export function texture(gl: GL, format: number, w: number, h: number, filter: number): WebGLTexture {
  const t = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}
