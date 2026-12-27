// Native server entry, loaded only by the paired Rune installation.
import { readFile } from "node:fs/promises";
import { setupServer } from "../index.js";
export default {
  id:"temp-sanitize",
  async setup(ctx){
    const data=JSON.parse(await readFile(new URL("../bridge-token.json",import.meta.url),"utf8"));
    if(typeof data.token!=="string"||! /^(?:[a-f0-9]{64})$/.test(data.token))throw new Error("Native bridge not configured");
    return setupServer(ctx,data.token);
  }
};
