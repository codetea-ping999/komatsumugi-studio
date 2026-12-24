// Coordinates are CSS pixels inside the stage padding-box. The Studio video is
// untransformed and uses object-fit:contain with centered object-position.
export function containRect(x:number,y:number,w:number,h:number,vw:number,vh:number) {
  if (![x,y,w,h,vw,vh].every(Number.isFinite) || Math.min(w,h,vw,vh)<=0) return null;
  const s=Math.min(w/vw,h/vh), width=vw*s, height=vh*s;
  return {left:x+(w-width)/2,top:y+(h-height)/2,width,height};
}

export function bindReviewRect(video:HTMLVideoElement, canvas:HTMLCanvasElement,
  draw:()=>boolean, failed:()=>void, suspended:(value:boolean)=>void) {
  const stage=canvas.parentElement, doc=video.ownerDocument,win=doc.defaultView;
  // Native Safari video fullscreen/PiP need not have a document fullscreen element.
  const webkitVideo=video as HTMLVideoElement & {webkitPresentationMode?:string;webkitDisplayingFullscreen?:boolean};
  if(!stage || !win) return ()=>{};
  let ended=false,dirty=true,pip=doc.pictureInPictureElement===video;
  const sync=()=>{
    if(ended) return;
    const hide=()=>{canvas.style.visibility="hidden";dirty=true;};
    const mode=webkitVideo.webkitPresentationMode;
    const nativePresentation=mode==="fullscreen" || mode==="picture-in-picture" ||
      (mode===undefined && webkitVideo.webkitDisplayingFullscreen===true);
    const outsideStage=!!doc.fullscreenElement || pip || doc.pictureInPictureElement===video || nativePresentation;
    suspended(outsideStage);
    if(video.readyState<1 || outsideStage){hide();return;}
    const v=video.getBoundingClientRect(),p=stage.getBoundingClientRect(),c=win.getComputedStyle(video);
    const num=(value:string)=>parseFloat(value)||0;
    const l=num(c.borderLeftWidth)+num(c.paddingLeft),r=num(c.borderRightWidth)+num(c.paddingRight);
    const t=num(c.borderTopWidth)+num(c.paddingTop),b=num(c.borderBottomWidth)+num(c.paddingBottom);
    const rect=containRect(v.left-p.left-stage.clientLeft+stage.scrollLeft+l,
      v.top-p.top-stage.clientTop+stage.scrollTop+t,v.width-l-r,v.height-t-b,video.videoWidth,video.videoHeight);
    if(!rect){hide();return;}
    const style=canvas.style;
    style.left=rect.left+"px";style.top=rect.top+"px";style.width=rect.width+"px";style.height=rect.height+"px";
    // Keep the long side at 320 texels. Changing the drawing buffer clears it.
    const s=320/Math.max(video.videoWidth,video.videoHeight);
    const bw=Math.max(1,Math.round(video.videoWidth*s)),bh=Math.max(1,Math.round(video.videoHeight*s));
    if(canvas.width!==bw){canvas.width=bw;dirty=true;}
    if(canvas.height!==bh){canvas.height=bh;dirty=true;}
    if(dirty){if(!draw()){hide();failed();return;}dirty=false;}
    style.visibility="visible";
  };
  const empty=()=>{canvas.style.visibility="hidden";dirty=true;};
  const entering=()=>{pip=true;sync();}, leaving=()=>{pip=false;sync();};
  const ro=typeof win.ResizeObserver==="function" ? new win.ResizeObserver(sync) : null;
  ro?.observe(stage,{box:"border-box"});ro?.observe(video,{box:"border-box"});
  video.addEventListener("loadedmetadata",sync);video.addEventListener("resize",sync);video.addEventListener("emptied",empty);
  video.addEventListener("enterpictureinpicture",entering);video.addEventListener("leavepictureinpicture",leaving);
  video.addEventListener("webkitpresentationmodechanged",sync);
  video.addEventListener("webkitbeginfullscreen",sync);video.addEventListener("webkitendfullscreen",sync);
  doc.addEventListener("fullscreenchange",sync);win.addEventListener("resize",sync);sync();
  return ()=>{ended=true;ro?.disconnect();video.removeEventListener("loadedmetadata",sync);
    video.removeEventListener("resize",sync);video.removeEventListener("emptied",empty);
    video.removeEventListener("enterpictureinpicture",entering);video.removeEventListener("leavepictureinpicture",leaving);
    video.removeEventListener("webkitpresentationmodechanged",sync);
    video.removeEventListener("webkitbeginfullscreen",sync);video.removeEventListener("webkitendfullscreen",sync);
    doc.removeEventListener("fullscreenchange",sync);win.removeEventListener("resize",sync);};
}
