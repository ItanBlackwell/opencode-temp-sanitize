// Native GUI uses the same bounded schemas and manager, with installation-specific
// authorization. No file path or arbitrary command is accepted from the GUI.
import { timingSafeEqual } from "node:crypto";
import { rpcDefinition } from "./rpc.js";
import { checkRelease } from "./desktop-updater.js";
export const NATIVE_RPC = "temp-sanitize-native";
const secretPattern = /^[a-f0-9]{64}$/;
export function protectRpc(token, handlers, version, check=checkRelease) {
  if(typeof token !== "string" || !secretPattern.test(token)) throw new Error("Native bridge not configured");
  const key=Buffer.from(token,"hex");
  const methods={...rpcDefinition.methods,updateCheck:{
    input:{type:"object",properties:{},required:[],additionalProperties:false},
    output:{type:"object",properties:{state:{type:"string"},version:{anyOf:[{type:"string"},{type:"null"}]}},required:["state","version"],additionalProperties:false}
  }};
  const definition={id:NATIVE_RPC,methods:{},events:{}};
  const secured={};
  for(const [name,method] of Object.entries(methods)){
    definition.methods[name]={...method,input:{...method.input,properties:{...method.input.properties,token:{type:"string"}},required:[...method.input.required,"token"]}};
    secured[name]=async(input,context)=>{
      if(typeof input?.token!=="string"||!secretPattern.test(input.token)||!timingSafeEqual(key,Buffer.from(input.token,"hex")))throw new Error("Native bridge unauthorized");
      const {token:ignored,...payload}=input;
      if(name==="updateCheck"){
        try{return await check(version);}
        catch{return {state:"error",version:null};}
      }
      return handlers[name](payload,context);
    };
  }
  return {definition,handlers:secured};
}
