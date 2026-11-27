import {ProofR9} from './proof-engine.mjs';
import {Chess} from './vendor/chess.mjs';
import {offers,choose} from './styl.mjs';
import profiles from './demo-profile.json' with {type:'json'};

export class TwinR9 {
  static async load(wasm,tableBytes,host){
    let captured=null,mode='General',personal=null;
    const base=await ProofR9.load(wasm,tableBytes,{now:host.now,emit:s=>{
      if(captured){captured.push(s);return;}
      if(s==='uciok'){
        host.emit('option name TwinProfile type combo default A var A var B var General var Off var Personal');
        host.emit('option name TwinWeights type string default empty');
      }
      host.emit(s);
    }});
    const run=cmd=>{captured=[];try{base.command(cmd);return captured;}finally{captured=null;}};
    return {command(line){
      const cmd=line.trim();
      const option=/^setoption name TwinProfile value (A|B|General|Personal|Off)$/.exec(cmd);
      if(option){mode=option[1];return true;}
      if(cmd==='setoption name TwinWeights value clear'){personal=null;return true;}
      if(cmd.startsWith('setoption name TwinWeights value ')){
        personal=null;
        try{const w=JSON.parse(cmd.slice('setoption name TwinWeights value '.length));
          if(Array.isArray(w)&&w.length===10&&w.every(x=>Number.isFinite(x)&&Math.abs(x)<=20))personal=w;
          else host.emit('info string invalid TwinWeights');
        }catch{host.emit('info string invalid TwinWeights');}return true;
      }
      if(!/^go movetime \d+$/.test(cmd))return base.command(cmd);
      const lines=run(cmd),msg=lines.find(s=>s.startsWith('info string proof '));
      if(!msg){for(const s of lines)host.emit(s);return true;}
      const proof=JSON.parse(msg.slice(18)),fen=run('fen').at(-1),list=offers(new Chess(fen));
      const options={A:choose(proof.choices,list,profiles.A),B:choose(proof.choices,list,profiles.B),
        General:choose(proof.choices,list,profiles.global),Off:proof.selected};
      if(personal)options.Personal=choose(proof.choices,list,personal);
      proof.selected=options[mode]??options.General;
      proof.profiles=options;proof.active=mode;proof.equivalent=proof.choices.filter(c=>c.plies===proof.choices[0].plies).length;
      for(const s of lines){
        if(s===msg)host.emit('info string proof '+JSON.stringify(proof));
        else if(s.startsWith('bestmove '))host.emit('bestmove '+proof.selected);
        else host.emit(s.replace(/ pv \S+$/,' pv '+proof.selected));
      }
      return true;
    }};
  }
}
