import { build } from "esbuild";
for(const [entry,outfile] of [["index.js","dist/server.mjs"],["src/rune-server.js","dist/native-server.mjs"]]){
  await build({entryPoints:[entry],bundle:true,platform:"node",target:"node22",format:"esm",outfile});
}
