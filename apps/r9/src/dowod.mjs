import { Chess } from '../vendor/chess.mjs';
const kings=[0,1,2,3,9,10,11,18,19,27];
const maps=Array.from({length:8},(_,t)=>Array.from({length:64},(_,s)=>{
  let x=s%8,y=s>>3;
  if(t&1)x=7-x;if(t&2)y=7-y;if(t&4)[x,y]=[y,x];
  return x+8*y;
}));
const orientations=Array.from({length:64},(_,s)=>maps.reduce((best,m)=>m[s]<best[s]?m:best,maps[0]));
export function lookup(bytes,kind,king,piece,defender,weak){
  const m=orientations[king],k=kings.indexOf(m[king]);
  return bytes[(kind==='q'?81920:0)+(((k*64+m[piece])*64+m[defender])*2+Number(weak))];
}
function decode(fen){
  const [placement,turn,rights,ep,clock]=fen.split(' ');
  if(rights!=='-'||ep!=='-')return null;
  const pieces=placement.replace(/[^a-z]/gi,'');
  if(!/^[kKQqRr]{3}$/.test(pieces)||!pieces.includes('k')||!pieces.includes('K'))return null;
  let rank=7,file=0,p=-1,kind='',strong='',kw=-1,kb=-1;
  for(const c of placement){
    if(c==='/'){rank--;file=0;continue;}
    if(c>='1'&&c<='8'){file+=Number(c);continue;}
    const s=rank*8+file++;
    if(c==='K')kw=s;else if(c==='k')kb=s;else{p=s;kind=c.toLowerCase();strong=c===kind?'b':'w';}
  }
  if(p<0)return null;
  return {kind,strong,k:strong==='w'?kw:kb,p,d:strong==='w'?kb:kw,weak:turn!==strong,clock:Number(clock)};
}
export const eligible=fen=>decode(fen)!==null;
const effective=(dtm,clock)=>dtm===0?0:dtm===254||dtm>100-clock?null:dtm;
export function prove(board,bytes){
  const pos=decode(board.fen());if(!pos)return null;
  const {kind,strong,k,p,d,weak,clock}=pos,raw=lookup(bytes,kind,k,p,d,weak);
  if(raw===255)return null;
  const plies=effective(raw,clock);
  const choices=[];
  for(const move of board.moves({verbose:true})){
    const child=decode(move.after);
    const dtm=child?lookup(bytes,child.kind,child.k,child.p,child.d,child.weak):254;
    if(dtm===255)throw Error('Illegal successor in proof table');
    choices.push({move:move.lan,san:move.san,plies:effective(dtm,child?.clock??0)});
  }
  choices.sort((a,b)=>{
    const x=a.plies??Infinity,y=b.plies??Infinity;
    if(x===y)return a.move.localeCompare(b.move);
    return weak?(x>y?-1:1):(x<y?-1:1);
  });
  const terminal=!choices.length?(raw===0?'mate':'stalemate'):clock>=100?'fifty':null;
  return {kind,strong,plies,terminal,selected:terminal?null:choices[0].move,choices};
}
// If a key occurred twice since the last irreversible move a future DTM line could draw by repetition.
export function replay(command,msLeft=()=>true){
  const [input,movelist='']=command.split(' moves ');
  const start=input==='position startpos'?new Chess():new Chess(input.slice('position fen '.length));
  const moves=movelist.trim()?movelist.trim().split(/\s+/):[];
  const fen=start.fen(),knownStart=fen.split(' ')[4]==='0';
  const seen=new Set([fen.split(' ').slice(0,4).join(' ')]);
  let uncertain=!knownStart;
  for(const m of moves){
    if(!msLeft())return null;
    const played=start.move({from:m.slice(0,2),to:m.slice(2,4),promotion:m[4]});
    const next=played.after.split(' '),key=next.slice(0,4).join(' ');
    if(next[4]==='0'){seen.clear();uncertain=false;}
    if(seen.has(key))uncertain=true;
    seen.add(key);
  }
  return uncertain?null:start;
}
