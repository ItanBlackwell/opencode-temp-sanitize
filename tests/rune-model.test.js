import {readFileSync} from "node:fs";
import vm from "node:vm";
import {describe,it,expect,vi} from "vitest";
const module={exports:{}};
vm.runInNewContext(readFileSync(new URL("../src/rune/model.js",import.meta.url),"utf8"),{module});
const {createModel,stored}=module.exports;
const policy={enabled:false,showIndicator:true,retentionDays:7,intervalMinutes:60,maxBytes:2147483648,maxFiles:100000,legacy:false};
const snapshot={id:"a",count:1,bytes:2,matchesSaved:true};
function fixture(){
  let current={...snapshot};
  const rpc=vi.fn(async(method,input)=>{
    switch(method){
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
    const values={protocol:{version:"0.3.13",root:"tmp"},settings:localSettings,history:[],candidates:snapshot,storageSummary:{id:""},indicator:{visible:true,count:1,bytes:2}};
    return {ok:true,json:{output:values[method]}};
  });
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
  expect(registrations.page.render(view,{}).kind).toBe("col");
  expect(registrations.slot.render(view).kind).toBe("row");
  registrations.command.run();expect(openSettings).toHaveBeenCalledWith("temporary-files");
});
