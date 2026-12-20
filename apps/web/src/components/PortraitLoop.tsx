import { useEffect, useState } from "react";
import { createOutputUrl, requestJson } from "../studioClient";
import "./PortraitLoop.css";

type Work = {name:string; image:string; score:number; change:string; job:string; scale:number};
type Study = {
  active:boolean; pending:string|null; names:string[]; available:string[];
  count:number; limit:number; error:string; history:Work[];
};

export function PortraitLoop() {
  const [study,setStudy] = useState<Study>();
  const [selected,setSelected] = useState<string[]>([]);
  const [limit,setLimit] = useState(6);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  useEffect(()=>{
    if(busy) return;
    let live=true;
    let timer:number;
    async function refresh(){
      try {
        const result=await requestJson<Study>("/portrait-loop");
        if(live) setStudy(result);
      } catch {
        // Unavailable unless the local backend explicitly enables the pilot.
        if(live) setStudy(undefined);
        return;
      }
      if(live) timer=window.setTimeout(refresh,6000);
    }
    void refresh();
    return ()=>{live=false;window.clearTimeout(timer)};
  },[busy]);
  async function send(action:string){
    setBusy(true);
    setError("");
    try {
      setStudy(await requestJson<Study>("/portrait-loop",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({action,names:selected,limit})
      }));
    } catch(e){setError(String(e))}
    finally {setBusy(false)}
  }
  if(!study?.available?.length) return null;
  const finished=study.limit>0 && study.count>=study.limit;
  const status=study.active?"制作中":study.pending?"この1枚で停止":finished?"完了":study.names.length?"一時停止":"待機中";
  return <section className="form-section study-loop">
    <div className="form-section__header">
      <h3>連続制作</h3><span role="status">{status} · {study.count} 枚{study.limit>0 && " / "+study.limit}</span>
    </div>
    {study.names.length>0 && <p>{study.names.join("、")} {study.pending && " ／ 生成待ち・生成中の作品があります"}</p>}
    <p>人が採用した作品の設定を引き継ぎ、シードだけ変えます。技術点は採用の判定ではありません。</p>
    {(error||study.error) && <p role="alert">{error||study.error}</p>}
    {study.active ? <button type="button" className="secondary-button" disabled={busy} onClick={()=>send("pause")}>次の生成を止める</button> :
      <>
        {!finished && study.names.length>0 && <button type="button" className="secondary-button" disabled={busy} onClick={()=>send("resume")}>続きから再開</button>}
        {!study.pending && <details><summary>新しい連続制作を設定</summary>
          <div className="study-roster">{study.available.map(name=>
            <label key={name}><input type="checkbox" checked={selected.includes(name)} onChange={e=>setSelected(e.target.checked?[...selected,name]:selected.filter(n=>n!==name))}/>{name}</label>)}</div>
          <label className="field-group">合計枚数<select value={limit} onChange={e=>setLimit(Number(e.target.value))}>
            {[1,3,6,12,24].map(n=><option key={n} value={n}>{n+"枚"}</option>)}
          </select></label>
          <p>ブラウザを閉じてもAPI稼働中は制作を続けます。APIを再起動したら、明示的に再開するまで新しい生成は始まりません。</p>
          <button className="secondary-button" type="button" disabled={busy||!selected.length} onClick={()=>send("start")}>{selected.length}人で開始</button>
        </details>}
      </>}
    {study.history.length>0 && <details open><summary>直近の作品と技術点</summary>
      <div className="study-works">{study.history.map(w=>
        <a key={w.job} href={createOutputUrl(w.image)??undefined} target="_blank" rel="noreferrer">
          <img src={createOutputUrl(w.image)??undefined} alt={w.name} loading="lazy"/>
          <strong>{w.name} · {w.score}</strong>
          <small>{w.change} · {w.scale}</small>
        </a>)}</div></details>}
  </section>
}
