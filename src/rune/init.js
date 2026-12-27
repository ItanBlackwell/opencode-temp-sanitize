"use strict";
const plugin=require("@opencode/plugin");
const ui=require("@opencode/ui");
const bridge=require("./bridge-token");
const version=require("./version");
const {createModel,display,stored,numeric}=require("./model");
const PAGE="temporary-files";
module.exports=plugin.defineWindow(ctx=>{
  const server=ctx.GetService("Server"),layout=ctx.GetService("Layout"),i18n=ctx.GetService("I18n");
  const changed=ctx.CreateSignal();
  const t=k=>i18n.T(k),num=v=>i18n.Number(v,{maxFraction:1});
  const date=v=>v?i18n.Date(Date.parse(v),"monthDayTimeZone"):"—";
  const size=n=>{const units=["B","KiB","MiB","GiB","TiB","PiB"];let i=0;while(n>=1024&&i<units.length-1){n/=1024;i++;}return num(n)+" "+units[i];};
  const metric=(k,v)=>t(k)+": "+num(v);
  const help={enabled:"helpEnabled",showIndicator:"helpIndicator",retentionDays:"helpRetention",intervalMinutes:"helpInterval",maxBytes:"helpBytes",maxFiles:"helpFiles",legacy:"helpLegacy"};
  const labels={retentionDays:"keepDays",maxBytes:"sizeWarning",maxFiles:"fileWarning"};
  const label=k=>t(labels[k]||k);
  const editors=Object.fromEntries(numeric.map(k=>[k,ctx.CreateEditor("")]));
  let filling=false,disposed=false,timer=null;
  async function rpc(method,input){
    const response=await server.RpcAsync("temp-sanitize-native",method,{...input,token:bridge.token},{server:"local",directory:bridge.directory,timeout:90});
    if(!response?.ok||response.json?.output===undefined)throw Error("RPC");
    return response.json.output;
  }
  const model=createModel({rpc,version,changed:()=>changed.Fire(),onPolicy:p=>{
    filling=true;
    try{for(const k of numeric)editors[k].SetText(display(k,p[k]));}
    finally{filling=false;}
  }});
  const s=model.s;
  for(const k of numeric)editors[k].Changed.Connect(value=>{if(!filling)model.edit(k,stored(k,value));});
  i18n.Changed.Connect(()=>changed.Fire());
  const open=()=>{model.openList();layout.OpenSettings(PAGE);};
  const weak={size:11,color:"text-weak",wrap:true,minW:0,shrink:true};
  const repository=()=>ctx.GetService("System").OpenExternal("https://github.com/ItanBlackwell/opencode-temp-sanitize");
  const button=(view,key,fn,disabled=false,variant="outline",props={})=>ui.button({text:t(key),size:"small",variant,disabled,onPress:view.Handler(fn),...props});
  const row=children=>ui.row({w:"full",minW:0,align:"center",justify:"end",gap:6,wrap:true},children);
  const section=(title,rows)=>ui.settingsList({title:t(title),w:"full"},rows);
  const setting=(title,description,control,id)=>ui.settingsRow({title,description,id},control);
  const summary=r=>[metric("removed",r.files),metric("dirs",r.dirs),metric("candidates",r.candidates),metric("warnings",r.errors)].join(" · ");
  function policyRow(view,k){
    const description=t(help[k])+(k==="enabled"||k==="intervalMinutes"?" "+t("helpScanOnly"):"");
    const control=numeric.includes(k)?ui.field({key:k,editor:editors[k],w:110,size:"small",invalid:s.policy[k]===null,disabled:s.busy,label:label(k)}):
      ui.switch({checked:s.policy[k],disabled:s.busy,label:label(k),onChange:view.Handler(e=>model.edit(k,e.checked))});
    return setting(label(k),description,control,k);
  }
  function pagination(view,p,total,fetch){
    return row([
      button(view,"common.goBack",()=>fetch(Math.max(0,p.offset-50)),s.busy||!p.offset),
      ui.text(num(p.offset+1)+"–"+num(p.offset+p.items.length)+" / "+num(total),weak),
      button(view,"common.goForward",()=>fetch(p.offset+50),s.busy||p.offset+50>=total)
    ]);
  }
  function confirm(view,kind,id){
    return setting(t("confirmClean"),kind==="selected"?metric("selected",s.selected.size):t("description"),row([
      button(view,"common.cancel",()=>model.setConfirm(null),s.busy),
      button(view,kind==="selected"?"cleanSelected":"clean",()=>model.clean(kind,id),s.busy,"danger")
    ]));
  }
  function candidateRows(view){
    const snap=s.snapshot,id=snap.id,p=s.page,can=model.canSelect(),selected=[...s.selected];
    const rows=[setting(metric("fileCount",snap.count),size(snap.bytes)+" · "+date(snap.time)+" · "+label("retentionDays")+": "+num(snap.retentionDays),
      button(view,"details",model.toggleList,s.busy))];
    if(snap.errors)rows.push(setting(metric("warnings",snap.errors)));
    if(snap.legacyCount)rows.push(setting(t("legacy"),t("helpLegacy"),ui.text(num(snap.legacyCount))));
    if(s.extended)rows.push(setting(metric("extended",s.extended.extended),metric("warnings",s.extended.errors)));
    if(s.notice)rows.push(setting(t("selectionChanged")));
    if(!s.listOpen||!snap.count)return rows;
    rows.push(setting(metric("selected",selected.length)+" / 500",model.dirty()?t("unsaved"):!snap.matchesSaved?t("preview"):undefined,row([
      button(view,"common.cancel",model.clear,s.busy||!selected.length),
      button(view,"extendRetention",()=>model.extend(selected,id),!can||!selected.length||!!s.confirm,"outline",{help:t("helpExtendRetention")}),
      button(view,"cleanSelected",()=>model.setConfirm("selected"),!can||!selected.length,"danger")
    ])));
    if(s.confirm==="selected")rows.push(confirm(view,"selected",id));
    if(!p)return rows;
    const all=p.items.length>0&&p.items.every(x=>s.selected.has(x.id));
    rows.push(setting(t("selectPage"),undefined,ui.checkbox({text:t("selectPage"),checked:all,disabled:!can||!!s.confirm||!all&&new Set([...selected,...p.items.map(x=>x.id)]).size>500,onChange:view.Handler(e=>model.selectPage(e.checked,id))})));
    rows.push(setting(t("details"),undefined,pagination(view,p,snap.count,model.fetchPage)));
    for(const item of p.items){
      rows.push(setting(item.path,size(item.bytes)+" · "+date(item.lastUsedAt),row([
        ui.checkbox({text:"",label:item.path,checked:s.selected.has(item.id),disabled:!can||!!s.confirm||!s.selected.has(item.id)&&selected.length>=500,onChange:view.Handler(e=>model.select(item.id,e.checked,id))}),
        button(view,"extendRetention",()=>model.extend([item.id],id),!can||!item.canExtend||!!s.confirm,"ghost",{text:"↻",label:t("extendRetention"),help:t("helpExtendRetention")})
      ])));
    }
    return rows;
  }
  function render(view,props){
    const nodes=[];
    if(s.error)nodes.push(ui.row({w:"full",wrap:true,align:"center",gap:8},[ui.text(t(s.error),{color:"status-danger",wrap:true}),button(view,"common.retry",model.load,s.busy)]));
    if(!s.policy){if(!s.error)nodes.push(ui.loader({}));return ui.col({w:"full",gap:10},nodes);}
    if(model.dirty())nodes.push(ui.row({w:"full",wrap:true,align:"center",gap:8},[ui.text(t("unsaved"),{color:"text-weak"}),button(view,"common.cancel",model.cancel,s.busy),button(view,"common.save",model.save,s.busy||!model.valid(),"contrast")]));
    nodes.push(section("policy",["enabled","showIndicator","retentionDays"].map(k=>policyRow(view,k))));
    const storage=[setting(t("scanned"),s.inventory?.id?size(s.inventory.bytes)+" · "+metric("fileCount",s.inventory.files)+" · "+metric("warnings",s.inventory.errors):"—",button(view,"scan",model.scan,s.busy))];
    storage.push(setting(t("policy"),undefined,row([button(view,"preview",model.preview,s.busy||!model.valid()),button(view,"clean",()=>model.setConfirm("all"),s.busy||model.dirty(),"danger")])));
    if(s.confirm==="all")storage.push(confirm(view,"all"));
    if(s.result)storage.push(setting(t(s.result.mode==="preview"?"preview":s.result.mode==="manual"?"manual":"automatic"),summary(s.result)));
    nodes.push(section("storage",storage));
    if(s.snapshot?.id)nodes.push(section("candidates",candidateRows(view)));
    nodes.push(button(view,"advanced",model.toggleAdvanced,false,"ghost",{text:(s.advanced?"▾ ":"▸ ")+t("advanced")}));
    if(s.advanced||["intervalMinutes","maxBytes","maxFiles","legacy"].includes(props?.target)){
      nodes.push(section("advanced",["intervalMinutes","maxBytes","maxFiles","legacy"].map(k=>policyRow(view,k))));
      if(s.root)nodes.push(ui.text(s.root,weak));
      if(s.inventory?.id){
        const rows=[setting(t("storage"),size(s.inventory.bytes),button(view,"details",model.toggleInventory,s.busy))];
        if(s.inventoryOpen&&s.inventoryPage){
          rows.push(setting(t("details"),undefined,pagination(view,s.inventoryPage,s.inventory.count,model.inventoryPage)));
          for(const r of s.inventoryPage.items)rows.push(setting(r.name,size(r.bytes)+" · "+metric("fileCount",r.files)+" · "+metric("warnings",r.errors),ui.text(t(r.protected?"protected":"inactive"),weak)));
        }
        nodes.push(section("storage",rows));
      }
      if(s.history.length)nodes.push(section("history",s.history.map(r=>setting(date(r.time)+" · "+t(r.mode),summary(r)))));
    }
    const update=s.update;
    nodes.push(section("updates",[setting(t("updates")+" · v"+version,update?t(update.state==="error"?"common.requestFailed":update.state)+(update.version?" · "+update.version:""):undefined,row([
      button(view,"check",model.updateCheck,s.busy),
      ...(update?.state==="available"?[button(view,"installUpdate",()=>ctx.GetService("System").OpenExternal("https://github.com/ItanBlackwell/opencode-temp-sanitize/releases/latest"))]:[])
    ]))]));
    nodes.push(ui.row({w:"full",align:"center",justify:"center",wrap:true,gap:4},[ui.text("© 2026 ItanBlackwell · © 2026 GFN-CIS · MIT",{...weak,size:10}),ui.button({text:"GitHub ↗",size:"small",variant:"ghost-muted",onPress:view.Handler(repository)})]));
    return ui.col({w:"full",gap:10,minW:0},nodes);
  }
  ctx.AddSettingsPage({id:PAGE,title:t("title"),description:t("description"),icon:"sanitize",
    entries:Object.keys(help).map(k=>({id:k,title:label(k),description:t(help[k]),keywords:"Temp Sanitize "+label(k)})),
    render:(view,props)=>view.Memo("temp-sanitize-settings",changed.Version()+":"+JSON.stringify(props?.target)+":"+numeric.map(k=>editors[k].Version()).join(","),()=>render(view,props))
  });
  ctx.AddCommand({id:"open-settings",title:"Temp Sanitize: "+t("title"),run:open});
  ctx.AddSlot({id:"cleanup-indicator",at:"sidebar.footer",order:110,render:view=>view.Memo("temp-sanitize-indicator",changed.Version(),()=>{
    if(!s.indicator?.visible)return null;
    const label=t("candidates")+" · "+metric("fileCount",s.indicator.count)+" · "+size(s.indicator.bytes);
    return ui.row({w:"full",align:"center"},[ui.box({key:"temp-sanitize-indicator",w:32,h:32,role:"button",focusable:true,label,help:label,hover:"surface-hover",radius:16,onPress:view.Handler(open)},[
      ui.box({w:28,h:28,pin:{left:2,top:2}},[ui.progressCircle({w:28,h:28,size:28,appearance:"indicator",strokeWidth:3,percentage:100,track:"surface-4",progress:ui.hex("#e4ad59")})]),
      ui.box({w:32,h:32,pin:{left:0,top:0},center:true},[ui.icon("sanitize",{size:26})])
    ])]);
  })});
  function schedule(){if(!disposed)timer=task.delay(5,async()=>{timer=null;if(!s.saved)await model.load();else await model.poll();schedule();});}
  ctx.Disposing.Connect(()=>{disposed=true;model.dispose();if(timer!==null)try{task.cancel(timer);}catch{}});
  task.spawn(async()=>{await model.load();schedule();});
});
