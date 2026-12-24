import { describe, expect, it } from "vitest";
import * as geometry from "./reviewRect";
import * as optics from "./reviewLight";

// Pure geometry and controlled browser/GPU lifecycle tests. Real playback is verified separately.
function probe(rectmod,lightmod){
 const {containRect,bindReviewRect}=rectmod,checks=[];
 function check(ok,label){if(!ok)throw Error(label);checks.push(label);}
 const reference=[[16,9,[0,0,1280,720]],[9,16,[437.5,0,405,720]],[1,1,[280,0,720,720]]];
 for(const [w,h,arr] of reference){const r=containRect(0,0,1280,720,w,h);check([r.left,r.top,r.width,r.height].every((v,i)=>v===arr[i]),w+':'+h);}
 check(containRect(0,0,0,720,9,16)===null&&containRect(0,0,1280,720,NaN,16)===null,'missing bounds/metadata');
 const emitter=()=>{const m=new Map();return {addEventListener(k,f){if(!m.has(k))m.set(k,new Set());m.get(k).add(f)},removeEventListener(k,f){m.get(k)?.delete(f)},fire(k){for(const f of m.get(k)??[])f({type:k})},count(){return [...m.values()].reduce((a,s)=>a+s.size,0)}}};
 let calls=0,disconnect=0,observer,videoX=95;
 const win={...emitter(),ResizeObserver:class{constructor(f){observer=f}observe(){}disconnect(){disconnect++}},getComputedStyle(){return {borderLeftWidth:'2px',paddingLeft:'3px',borderRightWidth:'1px',paddingRight:'4px',borderTopWidth:'1px',paddingTop:'2px',borderBottomWidth:'2px',paddingBottom:'1px'}}};
 const doc={...emitter(),defaultView:win,fullscreenElement:null,pictureInPictureElement:null};
 const st={getBoundingClientRect(){return {left:87,top:50}},clientLeft:2,clientTop:1,scrollLeft:3,scrollTop:0};
 const v={...emitter(),ownerDocument:doc,getBoundingClientRect(){return {left:videoX,top:56,width:1290,height:726}},readyState:0,videoWidth:9,videoHeight:16,paused:false,currentTime:2.1,volume:.6,src:'local.mp4'};
 const c={parentElement:st,style:{},width:320,height:180};let sub;
 const clean=bindReviewRect(v,c,()=>{calls++;return true},()=>{throw Error('unexpected fallback')},x=>{sub=x});
 check(calls===0&&c.style.visibility==='hidden','no draw before metadata');
 v.readyState=1;v.fire('loadedmetadata');check(c.style.left==='451.5px'&&c.style.top==='8px'&&c.style.width==='405px'&&c.style.height==='720px'&&c.width===180&&c.height===320&&calls===1,'portrait letterbox, border/padding/scroll, first draw');
 videoX+=4;observer();check(c.style.left==='455.5px'&&calls===1,'position-only resize does not draw');
 doc.fullscreenElement=v;doc.fire('fullscreenchange');check(sub&&c.style.visibility==='hidden','fullscreen suspends');
 doc.fullscreenElement=null;doc.fire('fullscreenchange');check(!sub&&calls===2&&c.style.visibility==='visible','fullscreen exit redraws');
 v.fire('enterpictureinpicture');check(sub&&c.style.visibility==='hidden','PiP suspends');v.fire('leavepictureinpicture');check(!sub&&calls===3&&c.style.visibility==='visible','PiP exit redraws');
 v.videoWidth=100;v.videoHeight=100;v.fire('resize');check(c.width===320&&c.height===320&&calls===4&&c.style.width==='720px','source aspect change redraws bounded buffer');
 v.fire('emptied');check(c.style.visibility==='hidden','emptied hides');v.fire('loadedmetadata');check(calls===5,'reloaded metadata redraws');
 check(v.src==='local.mp4'&&v.volume===.6&&v.currentTime===2.1&&!v.paused,'original media state never set');
 clean();const prev=calls;v.fire('resize');observer();check(disconnect===1&&win.count()+doc.count()+v.count()===0&&calls===prev,'listeners and late observer cleaned');
 let glLost=false,next=0,readAttr=true,deleted=0,draws=0,bound=null,lastOpt,uniforms=[];
 const ctx={VERTEX_SHADER:1,FRAGMENT_SHADER:2,COMPILE_STATUS:3,LINK_STATUS:4,TRIANGLES:5,NO_ERROR:0,
 getContextAttributes(){return glLost?null:{preserveDrawingBuffer:readAttr}},isContextLost(){return glLost},createShader(){return ++next},createProgram(){return ++next},shaderSource(){},compileShader(){},getShaderParameter(){return true},attachShader(){},linkProgram(){},getProgramParameter(){return true},getUniformLocation(){return {}},uniform2f(_,x,y){uniforms=[x,y]},viewport(){},useProgram(x){bound=x},drawArrays(){if(!bound)throw Error('unbound');draws++},getError(){return 0},deleteProgram(){if(bound!==null)throw Error('bound on release');deleted++},deleteShader(){deleted++},getExtension(){throw Error('unexpected forced context loss')}};
 const surface={width:180,height:320,getContext(_,o){lastOpt=o;return ctx}};
 const one=lightmod.mountReviewLight(surface);check(one.draw()&&lastOpt.preserveDrawingBuffer===true&&Math.abs(uniforms[1]-16/9)<1e-7&&uniforms[0]===1,'portrait uniform uses physical pixel aspect');one.dispose();one.dispose();
 const two=lightmod.mountReviewLight(surface);check(two.draw()&&deleted===3&&draws===2,'same context StrictMode reactivation, idempotent disposal');two.dispose();check(deleted===6,'all GPU objects released');
 const three=lightmod.mountReviewLight(surface);glLost=true;check(!three.draw(),'context loss stops drawing');three.dispose();check(deleted===6,'no invalid deletes on lost context');
 glLost=false;readAttr=false;check(lightmod.mountReviewLight(surface)===null,'unsupported retention degrades safely');return checks;
}

describe("preview-only optical layer", () => {
  it("satisfies the 22 geometry, media-state and GPU lifecycle checks", () => {
    expect(probe(geometry, optics)).toHaveLength(22);
  });
});

function probeNative(rectmod){
  const {bindReviewRect}=rectmod, checks=[];
  const check=(ok,label)=>{if(!ok)throw Error(label);checks.push(label)};
  const emitter=()=>{const m=new Map();return {addEventListener(k,f){if(!m.has(k))m.set(k,new Set());m.get(k).add(f)},removeEventListener(k,f){m.get(k)?.delete(f)},fire(k){for(const f of m.get(k)??[])f({type:k})},count(){return [...m.values()].reduce((a,s)=>a+s.size,0)}}};
  const win={...emitter(),getComputedStyle(){return {}}};
  const doc={...emitter(),defaultView:win,fullscreenElement:null,pictureInPictureElement:null};
  const stage={getBoundingClientRect(){return {left:0,top:0}},clientLeft:0,clientTop:0,scrollLeft:0,scrollTop:0};
  const v={...emitter(),ownerDocument:doc,getBoundingClientRect(){return {left:0,top:0,width:1280,height:720}},readyState:1,videoWidth:9,videoHeight:16,currentTime:2.1,volume:.6,src:'local.mp4',paused:false,webkitPresentationMode:'inline'};
  const c={parentElement:stage,style:{},width:320,height:180};let sub,calls=0;
  const stop=bindReviewRect(v,c,()=>{calls++;return true},()=>{throw Error('unexpected fallback')},x=>{sub=x});
  check(calls===1&&!sub&&c.style.visibility==='visible','native inline draws');
  v.webkitPresentationMode='fullscreen';v.fire('webkitpresentationmodechanged');check(sub&&calls===1&&c.style.visibility==='hidden','native fullscreen hides with no document fullscreen element');
  v.webkitPresentationMode='picture-in-picture';v.fire('webkitpresentationmodechanged');check(sub&&calls===1&&c.style.visibility==='hidden','native fullscreen to PiP remains hidden');
  v.webkitPresentationMode='inline';v.fire('webkitpresentationmodechanged');check(!sub&&calls===2&&c.style.visibility==='visible','native inline recovery draws exactly once');
  v.webkitPresentationMode='picture-in-picture';v.fire('webkitpresentationmodechanged');check(sub&&calls===2&&c.style.visibility==='hidden','native PiP suspends');
  v.webkitPresentationMode='inline';v.fire('webkitpresentationmodechanged');check(!sub&&calls===3&&c.style.visibility==='visible','native PiP exit draws exactly once');
  delete v.webkitPresentationMode;v.webkitDisplayingFullscreen=true;v.fire('webkitbeginfullscreen');check(sub&&calls===3&&c.style.visibility==='hidden','legacy begin fullscreen suspends');
  v.webkitDisplayingFullscreen=false;v.fire('webkitendfullscreen');check(!sub&&calls===4&&c.style.visibility==='visible','legacy exit redraws');
  check(v.currentTime===2.1&&v.volume===.6&&v.src==='local.mp4'&&!v.paused,'native transitions preserve media state');
  stop();v.webkitDisplayingFullscreen=true;v.fire('webkitbeginfullscreen');check(win.count()+doc.count()+v.count()===0&&calls===4,'all native listeners removed');
  v.webkitPresentationMode='picture-in-picture';let initial;
  const stop2=bindReviewRect(v,c,()=>{calls++;return true},()=>{throw Error('unexpected fallback')},x=>{initial=x});
  check(initial&&calls===4&&c.style.visibility==='hidden','already-in-PiP mount suspends before first draw');stop2();
  return checks;
}

describe("native video presentation", () => {
  it("suspends across Safari native fullscreen / PiP and cleans up", () => {
    expect(probeNative(geometry)).toHaveLength(11);
  });
});
