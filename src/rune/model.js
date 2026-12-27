"use strict";
const numeric=["retentionDays","intervalMinutes","maxBytes","maxFiles"];
const flags=["enabled","showIndicator","legacy"];
const GIB=1024**3;
const max=k=>k==="retentionDays"?3650:k==="intervalMinutes"?1440:Number.MAX_SAFE_INTEGER;
const valid=p=>!!p&&flags.every(k=>typeof p[k]==="boolean")&&numeric.every(k=>Number.isSafeInteger(p[k])&&p[k]>0&&p[k]<=max(k));
const display=(k,v)=>String(k==="maxBytes"?v/GIB:v);
const stored=(k,value)=>{
  if(!/^(?:\d+)(?:\.\d+)?$/.test(String(value).trim()))return null;
  const n=Number(value),v=k==="maxBytes"?Math.round(n*GIB):n;
  return Number.isSafeInteger(v)&&v>0&&v<=max(k)?v:null;
};
// Only stable method/error codes are shown in the UI. No server response text,
// file paths, tokens, or other private data are copied into diagnostics.
const errorCodes=["rpc.unavailable","rpc.method_not_found","rpc.invalid_input","rpc.invalid_output","rpc.internal","operation_failed","bridge_unauthorized","service_starting","UnauthorizedError"];
const rpcFailure=(method,code,status)=>{
  const error=Error("RPC");
  error.diagnostic=method+" / "+code+(Number.isInteger(status)&&status>=100&&status<=599?" / HTTP "+status:"");
  return error;
};
function createRpc(server,bridge){
  return async(method,input)=>{
    let response;
    try{
      response=await server.RpcAsync("temp-sanitize-native",method,{token:bridge.token,...input},{server:"local",directory:bridge.directory,timeout:90});
    }catch{throw rpcFailure(method,"transport");}
    if(!response?.ok){
      const code=response?.json?.type||response?.json?.code||response?.json?._tag;
      throw rpcFailure(method,errorCodes.includes(code)?code:"request_failed",response?.status);
    }
    const output=response.json?.output;
    if(output===undefined||output===null)throw rpcFailure(method,"missing_output",response.status);
    if(method==="bootstrap"){
      if(output.status!=="ok"||typeof output.details!=="string")throw rpcFailure(method,"invalid_response",response.status);
      try{return JSON.parse(output.details);}catch{throw rpcFailure(method,"invalid_json",response.status);}
    }
    return output;
  };
}
function createModel({rpc,version,changed,onPolicy=()=>{}}){
  const s={saved:null,policy:null,root:"",snapshot:null,page:null,inventory:null,inventoryPage:null,history:[],result:null,extended:null,
    indicator:null,selected:new Set(),busy:false,ready:false,error:"",diagnostic:"",confirm:null,notice:false,listOpen:false,advanced:false,inventoryOpen:false,update:null};
  let disposed=false,polling=false,epoch=0;
  const dirty=()=>!!s.saved&&JSON.stringify(s.policy)!==JSON.stringify(s.saved);
  const canSelect=()=>!disposed&&!s.busy&&!dirty()&&!!s.snapshot?.id&&s.snapshot.matchesSaved===true;
  const redraw=()=>{if(!disposed)changed();};
  const clear=()=>{s.selected=new Set();s.confirm=null;};
  async function fetchPage(offset){
    if(!s.snapshot?.id||!s.snapshot.count){s.page=null;return;}
    const id=s.snapshot.id;
    const page=await rpc("candidatePage",{snapshotId:id,offset});
    if(s.snapshot?.id===id&&page.snapshotId===id)s.page=page;
  }
  async function candidates(){
    const next=await rpc("candidates",{});
    if(s.snapshot?.id!==next.id){
      s.notice=s.selected.size>0;clear();s.page=null;
    }
    s.snapshot=next;
    if(s.listOpen&&next.count&&!s.page)await fetchPage(0);
  }
  async function load(){
    const initial=await rpc("bootstrap",{});
    if(initial?.revision!==2||initial?.protocol?.version!==version){
      const error=Error("restart");error.diagnostic="bootstrap / version_mismatch";throw error;
    }
    if(!valid(initial.settings)||!Array.isArray(initial.history)||!initial.candidates||!initial.inventory||!initial.indicator){
      throw rpcFailure("bootstrap","invalid_state");
    }
    const policy={...initial.settings};
    try{onPolicy(policy);}catch{throw rpcFailure("bootstrap","editor_initialization");}
    s.root=initial.protocol.root;s.saved=initial.settings;s.policy=policy;
    s.history=initial.history;s.snapshot=initial.candidates;s.inventory=initial.inventory;s.indicator=initial.indicator;
    s.page=null;s.inventoryPage=null;clear();s.ready=true;
  }
  async function inventoryPage(offset){
    if(!s.inventory?.id)return;
    s.inventoryPage=await rpc("storagePage",{snapshotId:s.inventory.id,offset});
  }
  async function indicator(){try{s.indicator=await rpc("indicator",{});}catch{s.indicator=null;}}
  async function run(fn,refreshIndicator=true){
    if(disposed||s.busy)return false;
    epoch++;s.busy=true;s.error="";s.diagnostic="";redraw();
    try{await fn();if(refreshIndicator)await indicator();return true;}
    catch(e){s.error=e?.message==="restart"?"restart":"common.requestFailed";s.diagnostic=e?.diagnostic||"interface / operation_failed";clear();return false;}
    finally{s.busy=false;redraw();}
  }
  async function poll(manual=false){
    if(disposed||s.busy||polling)return;
    polling=true;const start=epoch;
    const current=()=>!disposed&&!s.busy&&epoch===start;
    try{
      const indicatorState=await rpc("indicator",{});
      if(!current())return;
      s.indicator=indicatorState;
      if(s.saved){
        const next=await rpc("candidates",{});
        if(current()){
          const rotated=s.snapshot?.id!==next.id;
          const history=rotated?await rpc("history",{}):s.history;
          const page=s.listOpen&&next.id&&next.count&&(rotated||!s.page)?await rpc("candidatePage",{snapshotId:next.id,offset:0}):null;
          if(!current())return;
          if(rotated){s.notice=s.selected.size>0;clear();s.page=null;}
          s.snapshot=next;s.history=history;
          if(page?.snapshotId===next.id)s.page=page;
          if(manual||s.diagnostic.startsWith("poll / ")){s.error="";s.diagnostic="";}
          redraw();
        }
      }
    }catch(e){if(current()){s.indicator=null;clear();s.snapshot=null;s.page=null;s.error="common.requestFailed";s.diagnostic="poll / "+(e?.diagnostic||"interface");redraw();}}
    finally{polling=false;}
  }
  function edit(k,v){
    if(disposed||s.busy||!s.policy||!numeric.includes(k)&&!flags.includes(k))return;
    epoch++;s.policy={...s.policy,[k]:v};clear();s.notice=false;s.extended=null;redraw();
  }
  function cancel(){
    if(disposed||s.busy||!s.saved)return;
    epoch++;s.policy={...s.saved};onPolicy(s.policy);clear();redraw();
  }
  function select(id,checked,snapshotId){
    if(!canSelect()||s.confirm||s.snapshot.id!==snapshotId||!s.page?.items.some(x=>x.id===id))return;
    if(checked&&s.selected.size<500)s.selected.add(id);
    else if(!checked)s.selected.delete(id);
    redraw();
  }
  function selectPage(checked,snapshotId){
    if(!canSelect()||s.confirm||s.snapshot.id!==snapshotId||!s.page)return;
    const ids=s.page.items.map(x=>x.id);
    if(checked&&new Set([...s.selected,...ids]).size>500)return;
    for(const id of ids)checked?s.selected.add(id):s.selected.delete(id);
    redraw();
  }
  function setConfirm(kind){
    if(disposed||s.busy||dirty()||kind==="selected"&&(!canSelect()||!s.selected.size))return;
    s.confirm=kind;redraw();
  }
  async function extend(ids,snapshotId){
    if(!canSelect()||s.confirm||s.snapshot.id!==snapshotId||!ids.length||ids.length>500)return false;
    return run(async()=>{
      s.extended=await rpc("extendSelected",{snapshotId,ids});
      clear();await candidates();
    });
  }
  async function clean(kind,snapshotId){
    if(disposed||s.busy||dirty()||s.confirm!==kind||kind==="selected"&&(!canSelect()||s.snapshot.id!==snapshotId||!s.selected.size))return false;
    return run(async()=>{
      s.result=kind==="all"?await rpc("clean",{confirmed:true}):await rpc("cleanSelected",{confirmed:true,snapshotId,ids:[...s.selected]});
      clear();s.inventory=null;s.inventoryPage=null;s.history=await rpc("history",{});await candidates();
    });
  }
  return {s,dirty,canSelect,valid:()=>valid(s.policy),edit,cancel,select,selectPage,setConfirm,extend,clean,poll,
    clear:()=>{clear();redraw();},
    load:()=>run(load,false),
    save:()=>!s.busy&&valid(s.policy)&&dirty()?run(async()=>{s.saved=await rpc("save",s.policy);s.policy={...s.saved};onPolicy(s.policy);clear();await candidates();}):false,
    preview:()=>!s.busy&&valid(s.policy)?run(async()=>{s.result=await rpc("preview",s.policy);s.listOpen=true;await candidates();s.history=await rpc("history",{});}):false,
    scan:()=>run(async()=>{s.inventory=await rpc("analyze",{});s.inventoryOpen=true;s.advanced=true;await inventoryPage(0);}),
    openList:()=>{s.listOpen=true;redraw();if(!s.busy&&s.snapshot?.count&&!s.page)return run(()=>fetchPage(0));},
    toggleList:()=>{if(s.listOpen){s.listOpen=false;redraw();}else return run(async()=>{s.listOpen=true;await fetchPage(0);});},
    toggleAdvanced:()=>{s.advanced=!s.advanced;redraw();},
    toggleInventory:()=>{s.inventoryOpen=!s.inventoryOpen;redraw();if(s.inventoryOpen&&!s.inventoryPage)return run(()=>inventoryPage(0));},
    fetchPage:offset=>run(()=>fetchPage(offset)),
    inventoryPage:offset=>run(()=>inventoryPage(offset)),
    updateCheck:()=>run(async()=>{s.update=await rpc("updateCheck",{});}),
    dispose:()=>{disposed=true;clear();}
  };
}
module.exports={createModel,createRpc,valid,display,stored,numeric,flags};
