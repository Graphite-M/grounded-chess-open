import {Chess} from '../vendor/chess.mjs';
import {stats,offers,observe,model} from './styl.mjs';
export function userProfile(pgn,side,global){
  if(typeof pgn!=='string'||pgn.length>150000)throw Error('Wklej zapis jednej partii PGN.');
  if((pgn.match(/^\[Event /gm)??[]).length>1)throw Error('Wybierz jedną partię PGN.');
  const game=new Chess();game.loadPgn(pgn);const statistics=stats();
  for(const move of game.history({verbose:true})){
    if(move.color!==side||move.before.split(' ')[0].replace(/[^a-z]/gi,'').length>8)continue;
    observe(statistics,offers(new Chess(move.before)),move.lan);
  }
  if(!statistics.n)throw Error('Ta partia nie zawiera ruchów wybranego koloru przy najwyżej ośmiu bierkach.');
  return {weights:model(statistics,24,global),moves:statistics.n};
}
