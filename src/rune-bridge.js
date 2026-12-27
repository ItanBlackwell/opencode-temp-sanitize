// Native GUI uses the same bounded schemas and manager, with installation-specific
// authorization. No file path or arbitrary command is accepted from the GUI.
import { timingSafeEqual } from "node:crypto";
import { rpcDefinition } from "./rpc.js";
import { checkRelease } from "./desktop-updater.js";
export const NATIVE_RPC = "temp-sanitize-native";
export const BRIDGE_REVISION = 2;
const secretPattern = /^[a-f0-9]{64}$/;
export function protectRpc(token, handlers, version, check=checkRelease) {
  if(typeof token !== "string" || !secretPattern.test(token)) throw new Error("Native bridge not configured");
  const key=Buffer.from(token,"hex");
  const methods={...rpcDefinition.methods,bootstrap:{
    input:{type:"object",properties:{},required:[],additionalProperties:false},
    output:{type:"object",properties:{status:{type:"string"},details:{type:"string"}},required:["status","details"],additionalProperties:false},
    errors:rpcDefinition.methods.protocol.errors
  },updateCheck:{
    input:{type:"object",properties:{},required:[],additionalProperties:false},
    output:{type:"object",properties:{state:{type:"string"},version:{anyOf:[{type:"string"},{type:"null"}]}},required:["state","version"],additionalProperties:false}
  }};
  const definition={id:NATIVE_RPC,methods:{},events:{}};
  const secured={};
  for(const [name,method] of Object.entries(methods)){
    definition.methods[name]={...method,errors:{...method.errors,bridge_unauthorized:{type:"object",properties:{},required:[],additionalProperties:false}},input:{...method.input,properties:{...method.input.properties,token:{type:"string"}},required:[...method.input.required,"token"]}};
    secured[name]=async(input,context)=>{
      if(typeof input?.token!=="string"||!secretPattern.test(input.token)||!timingSafeEqual(key,Buffer.from(input.token,"hex"))){
        if(context?.error)return context.error("bridge_unauthorized","Native bridge pairing must be refreshed.",{});
        throw new Error("Native bridge unauthorized");
      }
      const {token:ignored,...payload}=input;
      if(name==="bootstrap"){
        // A single read-only round trip avoids losing the entire settings page
        // between separately loaded RPCs during OpenCode startup/reload. The
        // flat JSON envelope is also used by the native Usage Dashboard bridge.
        try{
          const protocol=await handlers.protocol({},context);
          const settings=await handlers.settings({},context);
          const history=await handlers.history({},context);
          const candidates=await handlers.candidates({},context);
          const inventory=await handlers.storageSummary({},context);
          const indicator=await handlers.indicator({},context);
          // Propagate a declared error instead of serializing it as a success.
          for(const value of [protocol,settings,history,candidates,inventory,indicator]){
            if(value instanceof Error||value?.type==="operation_failed")return value;
          }
          return {status:"ok",details:JSON.stringify({revision:BRIDGE_REVISION,protocol,settings,history,candidates,inventory,indicator})};
        }catch(error){
          if(context?.error)return context.error("operation_failed","Temporary Files initialization failed. See server log.",{method:"bootstrap"});
          throw error;
        }
      }
      if(name==="updateCheck"){
        try{return await check(version);}
        catch{return {state:"error",version:null};}
      }
      return handlers[name](payload,context);
    };
  }
  return {definition,handlers:secured};
}
