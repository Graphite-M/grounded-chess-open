import {userProfile} from './importuj.mjs';
import { Chess } from '../vendor/chess.mjs';
const $=id=>document.getElementById(id);
const data=JSON.parse($('embedded').textContent);
const workerSource='self.fetch=async()=>new Response(Uint8Array.from(atob("'+data.wasm+'"),c=>c.charCodeAt(0)));\n'+atob(data.worker);
// Resolve the module directly from disk without requiring a network origin.
const adapted=workerSource.replace(/new URL\((\w+),self\.location\.href\)/g,'$1');
const url=URL.createObjectURL(new Blob([adapted],{type:'application/javascript'}));
const worker=new Worker(url);
let board=new Chess(), origin,chosen=null,busy=false,ready=false,info=null,event=null,proof=null,started=0,from=null;
const pieces={w:{p:'♟',n:'♞',b:'♝',r:'♜',q:'♛',k:'♚'},b:{p:'♟',n:'♞',b:'♝',r:'♜',q:'♛',k:'♚'}};
const localJudge=data.mode==='twin'&&location.protocol==='http:'&&location.hostname==='127.0.0.1'&&document.documentElement.dataset.r9Judge==='stockfish19';
let checking=false;
if(localJudge){
  $('localJudge').hidden=false;
  $('auditMove').onclick=async()=>{
    if(!chosen||checking)return;
    const measured=board.fen(),m=chosen;checking=true;draw();$('judgeResult').textContent='Stockfish liczy…';
    try{
      const response=await fetch('/api/audyt',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({fen:measured,move:m})});
      if(!response.ok)throw Error();
      const r=await response.json();if(measured!==board.fen()||m!==chosen)return;
      $('judgeResult').textContent='Stockfish 19: '+san(r.best)+' · '+r.value[r.best].toLocaleString('pl-PL')+'%. Ruch R9: '+san(m)+' · '+r.value[m].toLocaleString('pl-PL')+'% oczekiwanych punktów. Po 400 000 węzłów na ruch.';
    }catch{if(measured===board.fen())$('judgeResult').textContent='Lokalny sędzia nie zwrócił oceny.';}
    finally{checking=false;draw();}
  };
}
const sample=$('sample');
if(data.mode==='proof'||data.mode==='twin'){
  document.title='LEM Chess Lite R9 · Dowód mata';
  $('normalLabel').textContent='Ruch silnika';$('mirrorLabel').textContent='Odległość do mata';$('nodesLabel').textContent='Sprawdzone ruchy / węzły';
}
if(data.mode==='twin'){
  document.title='LEM Chess Lite R9 · Opponent Twin';
  $('profileBox').hidden=false;$('personalBox').hidden=false;
  $('profile').onchange=()=>{worker.postMessage('setoption name TwinProfile value '+$('profile').value);resetInfo();draw();if(!board.isGameOver()&&ready)$('analyse').click();};
  $('learn').onclick=()=>{try{
    const p=userProfile($('pgn').value,$('color').value,data.global);
    worker.postMessage('setoption name TwinWeights value '+JSON.stringify(p.weights));
    $('personal').disabled=false;$('profile').value='Personal';$('profile').onchange();
    $('learned').textContent='Profil gotowy · ruchy z partii: '+p.moves;
  }catch(e){$('learned').textContent=e.message;}};
}
for(const [i,p] of data.positions.entries())sample.add(new Option(p.name,i));
function resetInfo(){if($('judgeResult'))$('judgeResult').textContent='';if($('auditBox'))$('auditBox').open=false;proof=null;if($('styles'))$('styles').textContent='';$('branches').replaceChildren();chosen=null;info=null;event=null;for(const id of ['best','normal','mirror','nodes','ms'])$(id).textContent='—';$('notice').textContent='';}
function obj(m){return {from:m.slice(0,2),to:m.slice(2,4),promotion:m[4]};}
function san(m){if(!m)return '—';return board.moves({verbose:true}).find(x=>x.lan===m)?.san??m;}
function move(m){board.move(obj(m));from=null;resetInfo();draw();}
function draw(){
  if($('auditBox')){
    const record=data.positions.find(row=>row.fen===board.fen()&&row.reference)?.reference;
    $('auditBox').hidden=!record;
    if(record)$('auditText').textContent='Zapis z testu, po 400 000 węzłów na ruch. '+record.map(r=>san(r.move)+' · '+r.value.toLocaleString('pl-PL')+'% oczekiwanych punktów').join(' / ')+'.';
  }
  if($('auditMove'))$('auditMove').disabled=!chosen||busy||checking;const container=$('board');container.replaceChildren();
  const opts=from?board.moves({square:from,verbose:true}):[];
  for(let rank=8;rank;rank--)for(let file=0;file<8;file++){
    const sq='abcdefgh'[file]+rank,p=board.get(sq),b=document.createElement('button');
    b.className=((file+rank)%2===0?'light':'dark')+(p?.color==='w'?' white':'')+(sq===from?' sel':'')+(opts.some(m=>m.to===sq)?' target':'');
    b.setAttribute('aria-label',sq+(p?' '+p.color+p.type:''));b.textContent=p?pieces[p.color][p.type]:'';
    if(rank===1||file===0){const i=document.createElement('i');i.textContent=sq;b.append(i);}
    b.onclick=()=>{if(busy||board.isGameOver())return;const possible=opts.filter(m=>m.to===sq);
      if(possible.length){let m=possible[0];if(possible.length>1){const pick=prompt('Promocja: q, r, b lub n','q');m=possible.find(x=>x.promotion===pick);if(!m)return;}move(m.lan);return;}
      from=p?.color===board.turn()&&sq!==from?sq:null;draw();};
    container.append(b);
  }
  $('state').textContent=board.isGameOver()?(board.isCheckmate()?'Mat':'Remis'):(board.turn()==='w'?'Ruch białych':'Ruch czarnych');
  $('analyse').disabled=!ready||busy||board.isGameOver();$('play').disabled=!chosen||busy;
  $('undo').disabled=!board.history().length||busy;sample.disabled=busy;if($('profile'))$('profile').disabled=busy;if($('learn'))$('learn').disabled=busy;$('load').disabled=busy;
}
function load(fen){try{const fresh=new Chess(fen);board=fresh;origin=fresh.fen();from=null;resetInfo();worker.postMessage('ucinewgame');draw();}catch{$('notice').textContent='Nieprawidłowa pozycja FEN.';}}
sample.onchange=()=>load(data.positions[Number(sample.value)].fen);
$('load').onclick=()=>load($('fen').value.trim());
$('undo').onclick=()=>{board.undo();from=null;resetInfo();draw();};
$('play').onclick=()=>{if(chosen)move(chosen);};
$('analyse').onclick=()=>{if(busy)return;busy=true;resetInfo();draw();$('best').textContent='R9 liczy…';
  const moves=board.history({verbose:true}).map(m=>m.lan);
  started=performance.now();worker.postMessage('position fen '+origin+(moves.length?' moves '+moves.join(' '):''));worker.postMessage('go movetime 100');};
worker.onmessage=({data:line})=>{
  if(line==='readyok'){ready=true;draw();}
  if(line.startsWith('info string proof '))proof=JSON.parse(line.slice(18));
  else if(line.startsWith('info string arbiter '))event=JSON.parse(line.slice(20));
  else if(line.startsWith('info depth '))info=line;
  else if(line.startsWith('bestmove ')){
    const t=performance.now()-started;busy=false;chosen=line.split(' ')[1];if(!board.moves({verbose:true}).some(m=>m.lan===chosen))chosen=null;
    $('best').textContent=chosen?'R9 gra '+san(chosen):'Brak ruchu';$('normal').textContent=san(event?.first??chosen);
    $('mirror').textContent=event?.secondSearched?san(event.second):'—';$('nodes').textContent=Number(info?.match(/ nodes (\d+)/)?.[1]??0).toLocaleString('pl-PL');
    $('ms').textContent=t.toFixed(1)+' ms';$('notice').textContent=event?.secondSearched?(event.first!==event.second?'Oba przeszukania wskazały różne ruchy.':'Oba przeszukania wskazały ten sam ruch.'):'Pełny budżet na analizę podstawową.';
    if(data.mode==='proof'||data.mode==='twin'){
      $('notice').textContent='Ruch wybrany przez sieć i przeszukiwanie R9.';
      if(proof){
        $('mirror').textContent=proof.plies===null?'—':proof.plies+' półr.';
        if(proof.profiles)$('styles').textContent='Profil A · '+san(proof.profiles.A)+'　 Profil B · '+san(proof.profiles.B);
        const side=proof.strong==='w'?'Białe':'Czarne';
        $('best').textContent=proof.plies===null?'Teoretyczny remis':side+' matują w '+Math.ceil(proof.plies/2);
        $('notice').textContent='Wybierz dowolny legalny ruch, aby sprawdzić dalszy ciąg.';
        for(const branch of proof.choices){
          const btn=document.createElement('button');btn.textContent=branch.san+' · '+(branch.plies===null?'remis':branch.plies===0?'mat':branch.plies+' półr.');
          btn.onclick=()=>{move(branch.move);if(!board.isGameOver())$('analyse').click();};$('branches').append(btn);
        }
      }
    }
    draw();
  }else if(line.includes('failed to load')){$('notice').textContent=line;}
};
worker.onerror=()=>{$('notice').textContent='Przeglądarka nie uruchomiła lokalnego silnika.';busy=false;ready=false;draw();};
load(data.positions[0].fen);worker.postMessage('setoption name Hash value 16');worker.postMessage('isready');
