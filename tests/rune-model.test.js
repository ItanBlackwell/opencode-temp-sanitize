import {readFileSync} from "node:fs";
import vm from "node:vm";
import {describe,it,expect,vi} from "vitest";
const module={exports:{}};
vm.runInNewContext(readFileSync(new URL("../src/rune/model.js",import.meta.url),"utf8"),{module});
const {createModel,createRpc,stored}=module.exports;
const policy={enabled:false,showIndicator:true,retentionDays:7,intervalMinutes:60,maxBytes:2147483648,maxFiles:100000,legacy:false};
const snapshot={id:"a",count:1,bytes:2,matchesSaved:true};
const bootstrap=(s=snapshot)=>({revision:2,protocol:{version:"0.3.13",root:"tmp"},settings:policy,history:[],candidates:s,inventory:{id:""},indicator:{visible:s.count>0,count:s.count,bytes:s.bytes}});
function fixture(){
  let current={...snapshot};
  const rpc=vi.fn(async(method,input)=>{
    switch(method){
      case "bootstrap":return bootstrap(current);
      case "protocol":return {version:"0.3.13",root:"tmp"};
      case "settings":return policy;
      case "save":return input;
      case "history":return [];
      case "storageSummary":return {id:""};
      case "indicator":return {visible:current.count>0,count:current.count,bytes:current.bytes};
      case "candidates":return current;
      case "candidatePage":return {snapshotId:current.id,offset:0,items:[{id:0,canExtend:true}]};
      case "extendSelected":current={...current,id:"b",count:0};return {extended:1,errors:0};
      case "cleanSelected":current={...current,id:"c",count:0};return {files:1};
      default:throw Error(method);
    }
  });
  const m=createModel({rpc,version:"0.3.13",changed:vi.fn()});
  return {m,rpc,setSnapshot:v=>{current=v;}};
}
describe("Rune UI state",()=>{
  it("loads the same saved policy and requires a matching candidate snapshot",async()=>{
    const {m,rpc}=fixture();await m.load();await m.openList();
    expect(m.s.saved).toEqual(policy);
    m.select(0,true,"wrong");expect(m.s.selected.size).toBe(0);
    m.select(0,true,"a");expect(m.s.selected.size).toBe(1);
    m.edit("retentionDays",8);expect(m.dirty()).toBe(true);expect(m.s.selected.size).toBe(0);
    await m.extend([0],"a");expect(rpc.mock.calls.some(x=>x[0]==="extendSelected")).toBe(false);
    m.cancel();expect(m.dirty()).toBe(false);
  });
  it("renews retention instead of deleting and refreshes the badge",async()=>{
    const {m,rpc}=fixture();await m.load();await m.openList();
    await m.extend([0],"a");
    expect(rpc).toHaveBeenCalledWith("extendSelected",{snapshotId:"a",ids:[0]});
    expect(rpc.mock.calls.some(x=>x[0].startsWith("clean"))).toBe(false);
    expect(m.s.extended.extended).toBe(1);expect(m.s.indicator.visible).toBe(false);
    expect(m.s.snapshot.id).toBe("b");
  });
  it("never deletes without explicit confirmation and rejects stale IDs",async()=>{
    const {m,rpc}=fixture();await m.load();await m.openList();m.select(0,true,"a");
    await m.clean("selected","a");expect(rpc.mock.calls.some(x=>x[0]==="cleanSelected")).toBe(false);
    m.setConfirm("selected");await m.clean("selected","wrong");
    expect(rpc.mock.calls.some(x=>x[0]==="cleanSelected")).toBe(false);
    await m.clean("selected","a");expect(rpc).toHaveBeenCalledWith("cleanSelected",{confirmed:true,snapshotId:"a",ids:[0]});
  });
  it("invalidates stale selections and confirmations when the server rotates the snapshot",async()=>{
    const {m,setSnapshot}=fixture();await m.load();await m.openList();m.select(0,true,"a");m.setConfirm("selected");
    setSnapshot({...snapshot,id:"b"});await m.poll();
    expect(m.s.selected.size).toBe(0);expect(m.s.confirm).toBeNull();expect(m.s.notice).toBe(true);
  });
  it("recovers after RPC is initially unavailable and never leaves partial policy state",async()=>{
    const {m,rpc}=fixture();
    const err=Object.assign(Error("RPC"),{diagnostic:"bootstrap / rpc.unavailable / HTTP 400"});
    rpc.mockRejectedValueOnce(err);
    expect(await m.load()).toBe(false);expect(m.s.ready).toBe(false);expect(m.s.saved).toBeNull();
    expect(m.s.diagnostic).toContain("rpc.unavailable");
    expect(await m.load()).toBe(true);expect(m.s.ready).toBe(true);expect(m.s.error).toBe("");
  });
  it("recovers after failed editor initialization without committing a partially loaded policy",async()=>{
    let fail=true;
    const m=createModel({rpc:async()=>bootstrap(),version:"0.3.13",changed:vi.fn(),onPolicy:()=>{if(fail)throw Error("editor");}});
    expect(await m.load()).toBe(false);expect(m.s.saved).toBeNull();expect(m.s.diagnostic).toContain("editor_initialization");
    fail=false;expect(await m.load()).toBe(true);expect(m.s.ready).toBe(true);
  });
  it("reports a stale server revision and can retry after it reloads",async()=>{
    const {m,rpc}=fixture();rpc.mockResolvedValueOnce({...bootstrap(),revision:1});
    expect(await m.load()).toBe(false);expect(m.s.error).toBe("restart");
    expect(await m.load()).toBe(true);
  });
  it("reports transport failures, then clears a polling error without losing unsaved edits",async()=>{
    const {m,rpc}=fixture();await m.load();m.edit("retentionDays",8);
    rpc.mockRejectedValueOnce(Object.assign(Error("RPC"),{diagnostic:"indicator / transport"}));await m.poll();
    expect(m.s.diagnostic).toContain("poll /");expect(m.s.policy.retentionDays).toBe(8);
    await m.poll();expect(m.s.error).toBe("");expect(m.s.policy.retentionDays).toBe(8);
  });
  it("reports only safe codes and the HTTP status, not raw responses or bridge keys",async()=>{
    const server={RpcAsync:vi.fn(async()=>({ok:false,status:400,json:{type:"rpc.unavailable",message:"private-path"}}))};
    const rpc=createRpc(server,{token:"private-token",directory:"private-path"});
    await expect(rpc("bootstrap",{})).rejects.toMatchObject({diagnostic:"bootstrap / rpc.unavailable / HTTP 400"});
    server.RpcAsync.mockResolvedValueOnce({ok:false,status:400,json:{type:"private-token"}});
    await expect(rpc("bootstrap",{})).rejects.toMatchObject({diagnostic:"bootstrap / request_failed / HTTP 400"});
    server.RpcAsync.mockResolvedValueOnce({ok:true,status:200,json:{output:{status:"ok",details:"not JSON"}}});
    await expect(rpc("bootstrap",{})).rejects.toMatchObject({diagnostic:"bootstrap / invalid_json / HTTP 200"});
  });
  it("validates numeric text without rounding day counts",()=>{
    expect(stored("retentionDays","1.5")).toBeNull();
    expect(stored("retentionDays","0")).toBeNull();
    expect(stored("maxBytes","1.5")).toBe(1610612736);
  });
});

it("registers native settings, command, and a policy-gated footer slot",async()=>{
  const registrations={};
  const signal=()=>({Connect:vi.fn(),Fire:vi.fn(),Version:()=>0});
  const localSettings={...policy};
  const rpc=vi.fn(async(id,method,input,options)=>{
    expect(id).toBe("temp-sanitize-native");expect(input.token).toBe("test-token");expect(options.server).toBe("local");
    const values={bootstrap:{status:"ok",details:JSON.stringify(bootstrap())},protocol:{version:"0.3.13",root:"tmp"},settings:localSettings,history:[],candidates:snapshot,storageSummary:{id:""},indicator:{visible:true,count:1,bytes:2}};
    return {ok:true,json:{output:values[method]}};
  });
  rpc.mockResolvedValueOnce({ok:false,status:400,json:{type:"rpc.unavailable"}});
  const openSettings=vi.fn();
  const services={Server:{RpcAsync:rpc},Layout:{OpenSettings:openSettings},I18n:{T:k=>k,Number:n=>String(n),Date:n=>String(n),Changed:signal()}};
  const ctx={GetService:k=>services[k],CreateSignal:signal,CreateEditor:()=>({SetText:vi.fn(),Version:()=>0,Changed:signal()}),Disposing:signal(),
    AddSettingsPage:c=>registrations.page=c,AddCommand:c=>registrations.command=c,AddSlot:c=>registrations.slot=c};
  let spawned;
  const task={spawn:fn=>{spawned=fn();},delay:vi.fn(),cancel:vi.fn()};
  const ui=new Proxy({}, {get:(_,kind)=>(...args)=>({kind,args})});
  const target={exports:null};
  vm.runInNewContext(readFileSync(new URL("../src/rune/init.js",import.meta.url),"utf8"),{module:target,task,require:name=>({
    "@opencode/plugin":{defineWindow:setup=>setup(ctx)},"@opencode/ui":ui,"./bridge-token":{token:"test-token",directory:"local"},
    "./version":"0.3.13","./model":module.exports
  })[name]});
  await spawned;
  expect(registrations.page.id).toBe("temporary-files");
  expect(registrations.slot.at).toBe("sidebar.footer");
  const view={Memo:(_key,_version,render)=>render(),Handler:fn=>fn};
  expect(JSON.stringify(registrations.page.render(view,{}))).toContain("bootstrap / rpc.unavailable / HTTP 400");
  expect(registrations.slot.render(view)).toBeNull();
  // The actual native init entry schedules another attempt even if startup fails.
  expect(task.delay.mock.calls[0][0]).toBe(5);
  await task.delay.mock.calls[0][1]();
  expect(registrations.page.render(view,{}).kind).toBe("col");
  expect(JSON.stringify(registrations.page.render(view,{}))).not.toContain("rpc.unavailable");
  expect(registrations.slot.render(view).kind).toBe("row");
  registrations.command.run();expect(openSettings).toHaveBeenCalledWith("temporary-files");
});
