import fs from "node:fs";
import path from "node:path";
import { i18n } from "../src/i18n.js";
import metadata from "../package.json" with {type:"json"};
const out="dist/rune";
fs.rmSync(out,{recursive:true,force:true});
fs.mkdirSync(out,{recursive:true});
const source="src/rune";
for(const name of ["plugin.toml","init.js","model.js","icons"]){
  fs.cpSync(path.join(source,name),path.join(out,name),{recursive:true});
}
if(!fs.readFileSync(path.join(out,"plugin.toml"),"utf8").includes('version = "'+metadata.version+'"'))throw Error("Native manifest version mismatch");
fs.mkdirSync(path.join(out,"locales"));
for(const [locale,catalog] of Object.entries(i18n)){
  // Host common.* strings are not automatically inherited by plugin catalogs.
  const common=locale==="ru"?{save:"Сохранить",cancel:"Отмена",retry:"Повторить",requestFailed:"Не удалось выполнить запрос",goBack:"Назад",goForward:"Вперёд"}:
    {save:"Save",cancel:"Cancel",retry:"Retry",requestFailed:"Request failed",goBack:"Back",goForward:"Next"};
  fs.writeFileSync(path.join(out,"locales",locale+".json"),JSON.stringify({...catalog,...Object.fromEntries(Object.entries(common).map(([k,v])=>["common."+k,v]))}));
}
fs.writeFileSync(path.join(out,"version.js"),"module.exports = "+JSON.stringify(metadata.version)+";\n");
