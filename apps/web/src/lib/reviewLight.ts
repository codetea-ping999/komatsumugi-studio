// Original static optical-overlay study. No source pixels are sampled or modified.
export const vertex = `#version 300 es
out vec2 uv;
void main(){ vec2 p=vec2((gl_VertexID<<1)&2, gl_VertexID&2); uv=p; gl_Position=vec4(p*2.-1.,0.,1.); }`;
export const fragment = `#version 300 es
precision mediump float;
in vec2 uv; uniform vec2 metric; out vec4 color;
void main(){ float light=(1.-smoothstep(.04,.68,length((uv-vec2(.26,.77))*metric*vec2(1.,1.3))))*smoothstep(.25,.50,uv.y);
color=vec4(1.,.87,.66,.16*light); }`;
export function mountReviewLight(surface:HTMLCanvasElement): null | { draw:()=>boolean; dispose:()=>void } {
  let gl: WebGL2RenderingContext | null;
  try { gl = surface.getContext("webgl2",{alpha:true,premultipliedAlpha:false,antialias:false,preserveDrawingBuffer:true}); } catch { return null; }
  // Static opt-in, longest side 320 texels: retain the one draw without a per-frame render loop.
  if (!gl || !gl.getContextAttributes()?.preserveDrawingBuffer) return null;
  const ctx=gl;
  const shaders: WebGLShader[]=[];
  const program=ctx.createProgram();
  let disposed=false;
  const done=()=>{
    if(disposed) return;
    disposed=true;
    if(ctx.isContextLost()) return;
    // Release our objects, not the canvas context: React can remount on the same node.
    ctx.useProgram(null);
    if(program) ctx.deleteProgram(program);
    for(const s of shaders) ctx.deleteShader(s);
  };
  if(!program){done();return null;}
  for(const [type,source] of [[ctx.VERTEX_SHADER,vertex],[ctx.FRAGMENT_SHADER,fragment]] as const){
    const shader=ctx.createShader(type); if(!shader){done();return null;}
    shaders.push(shader);ctx.shaderSource(shader,source);ctx.compileShader(shader);
    if(!ctx.getShaderParameter(shader,ctx.COMPILE_STATUS)){done();return null;}
    ctx.attachShader(program,shader);
  }
  ctx.linkProgram(program); if(!ctx.getProgramParameter(program,ctx.LINK_STATUS)){done();return null;}
  const metric=ctx.getUniformLocation(program,"metric");
  if(metric===null){done();return null;}
  const draw=()=>{
    if(disposed || ctx.isContextLost()) return false;
    const unit=Math.min(surface.width,surface.height);
    if(unit<=0) return false;
    ctx.viewport(0,0,surface.width,surface.height);ctx.useProgram(program);
    ctx.uniform2f(metric,surface.width/unit,surface.height/unit);ctx.drawArrays(ctx.TRIANGLES,0,3);
    return ctx.getError()===ctx.NO_ERROR;
  };
  return {draw,dispose:done};
}
