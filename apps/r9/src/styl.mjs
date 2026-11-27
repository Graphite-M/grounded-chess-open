const vec=()=>Array(10).fill(0);
export const stats=()=>({picked:vec(),offered:vec(),n:0});
const xy=s=>[s.charCodeAt(0)-97,Number(s[1])-1];
const dist=(a,b)=>Math.max(Math.abs(a[0]-b[0]),Math.abs(a[1]-b[1]));
const center=a=>Math.max(Math.abs(a[0]-3.5),Math.abs(a[1]-3.5));
export function features(m,king){
  const a=xy(m.from),b=xy(m.to),k=xy(king);
  return [m.piece==='k',m.piece==='r',m.piece==='q',/[+#]/.test(m.san),!!m.captured,
    dist(b,k)<dist(a,k),center(b)<center(a),dist(a,b)>=3,a[0]===b[0],a[1]===b[1]].map(Number);
}
export function offers(board){
  const king=board.findPiece({type:'k',color:board.turn()==='w'?'b':'w'})[0];
  return board.moves({verbose:true}).map(m=>({move:m.lan,x:features(m,king)}));
}
export function observe(s,offered,actual){
  const selected=offered.find(o=>o.move===actual);if(!selected)return false;
  for(let i=0;i<10;i++){
    s.picked[i]+=selected.x[i];s.offered[i]+=offered.reduce((v,o)=>v+o.x[i],0)/offered.length;
  }
  s.n++;return true;
}
export function model(s,pseudo,prior=vec()){
  return s.picked.map((p,i)=>Math.log((p+pseudo*Math.exp(prior[i]))/(s.offered[i]+pseudo)));
}
export function choose(choices,offered,weights){
  const eligible=choices.filter(c=>c.plies===choices[0].plies);
  const score=m=>offered.find(o=>o.move===m).x.reduce((s,x,i)=>s+x*weights[i],0);
  let best=eligible[0],high=score(best.move);
  for(const c of eligible.slice(1)){const value=score(c.move);if(value>high){best=c;high=value;}}
  return best.move;
}
