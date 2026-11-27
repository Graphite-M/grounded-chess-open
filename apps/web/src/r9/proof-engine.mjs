import { LemChessLite } from './rdzen.ts';
import { eligible, prove, replay } from './dowod.mjs';
export class ProofR9{
  static async load(wasm,bytes,host){
    let fetchingFen=false,fen='',position='position startpos',chess960=false;
    const engine=await LemChessLite.load(wasm,{now:host.now,emit:s=>{if(fetchingFen)fen=s;else host.emit(s);}});
    return {command(line){
      const cmd=line.trim();
      if(cmd.startsWith('position '))position=cmd;
      if(cmd==='ucinewgame')position='position startpos';
      if(/^setoption name UCI_Chess960 value /i.test(cmd))chess960=/true$/i.test(cmd);
      const match=/^go movetime (\d+)$/.exec(cmd);
      if(chess960||!match)return engine.command(cmd);
      const budget=Math.max(1,Number(match[1]));
      const start=host.now();fetchingFen=true;
      try{engine.command('fen');}finally{fetchingFen=false;}
      if(!eligible(fen))return engine.command(cmd);
      const fallback=()=>engine.command('go movetime '+Math.max(1,Math.floor(budget-(host.now()-start))));
      const board=replay(position,()=>host.now()-start<30);
      if(!board)return fallback();
      const proof=prove(board,bytes);
      if(!proof||!proof.selected)return fallback();
      const sign=board.turn()===proof.strong?1:-1;
      const score=proof.plies===null?'cp 0':'mate '+(sign*Math.ceil(proof.plies/2));
      host.emit('info depth '+(proof.plies??0)+' score '+score+' nodes '+proof.choices.length+' time '+Math.round(host.now()-start)+' pv '+proof.selected);
      host.emit('info string proof '+JSON.stringify(proof));
      host.emit('bestmove '+proof.selected);
      return true;
    }};
  }
}
