// Score the two frozen profiles, released baseline, and generic control on the same R9 list.
import fs from "node:fs";
import path from "node:path";
import {gunzipSync} from "node:zlib";
import {pickPacked} from "./rank.mjs";
const [folder,features,weightsFile,out,shard="0",shards="1"]=process.argv.slice(2);
const weights=JSON.parse(fs.readFileSync(weightsFile));
const cohort=JSON.parse(fs.readFileSync(path.join(folder,"cohort.json")));
fs.mkdirSync(out,{recursive:true});
for(let pair=Number(shard);pair<cohort.length/2;pair+=Number(shards)){
  const records=JSON.parse(gunzipSync(fs.readFileSync(path.join(features,"pair-"+pair+".json.gz"))));
  if(records.length!==96)throw Error("Expected two complete 48-game records");
  const scored=records.map((r,j)=>{
    const player=cohort[2*pair+(j>=48?1:0)], b=player.test[j%48];
    if(r.count!==r.moves.length || r.y!==r.moves.indexOf(b.uci) || r.count<1 || r.count>4)throw Error("Invalid holdout record");
    const own=pickPacked(r.p[0],weights),peer=pickPacked(r.p[1],weights);
    const prior=r.released[0], matchedPrior=r.released[1];
    return {moves:r.moves,own,peer,prior,matchedPrior,generic:r.generic.indexOf(Math.max(...r.generic)),y:r.y,ply:r.ply};
  });
  const f=path.join(out,"pair-"+pair+".json");fs.writeFileSync(f+".partial",JSON.stringify(scored));fs.renameSync(f+".partial",f);
}
