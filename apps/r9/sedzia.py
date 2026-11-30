"""Loopback-only independent Stockfish audit for a move already chosen in the offline R9 demo."""
import argparse,json,os,re,shutil,subprocess
from http.server import BaseHTTPRequestHandler,HTTPServer
from pathlib import Path
import threading
HERE=Path(__file__).resolve().parent
def checked_position(fen,move):
    fields=fen.split(" ")
    if len(fields)!=6 or not re.fullmatch(r"[a-h][1-8][a-h][1-8][qrbn]?",move):return False
    b,s,c,e,h,f=fields;ranks=b.split("/")
    return (s in ("w","b") and len(ranks)==8 and b.count("K")==1 and b.count("k")==1
        and all(re.fullmatch(r"[prnbqkPRNBQK1-8]+",r) and sum(int(x) if x.isdigit() else 1 for x in r)==8 for r in ranks)
        and re.fullmatch(r"-|K?Q?k?q?",c) and re.fullmatch(r"-|[a-h][36]",e)
        and re.fullmatch(r"[0-9]{1,4}",h) and re.fullmatch(r"[1-9][0-9]{0,4}",f))
def exchange(p,cmd,end):
    p.stdin.write(cmd+"\n");p.stdin.flush();lines=[]
    for s in p.stdout:
        lines.append(s.strip())
        if lines[-1].startswith(end):return lines
    raise ValueError("Stockfish stopped the analysis")
def audit(path,fen,move):
    if not checked_position(fen,move):raise ValueError("Invalid FEN position or move")
    with subprocess.Popen([path],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True) as p:
        timer=threading.Timer(25,p.kill);timer.start()
        try:
            hello=exchange(p,"uci","uciok")
            identity=next(s[8:] for s in hello if s.startswith("id name "))
            if not re.match(r'^Stockfish 19(?:\s|$)',identity):raise ValueError("This referee requires Stockfish 19")
            exchange(p,"setoption name Threads value 1\nsetoption name Hash value 16\nsetoption name UCI_LimitStrength value false\nsetoption name UCI_ShowWDL value true\nisready","readyok")
            legal=exchange(p,"position fen "+fen+"\ngo perft 1","Nodes searched")
            if not any(s.startswith(move+": ") for s in legal):raise ValueError("Illegal move in this position")
            def search(forced=None):
                exchange(p,"ucinewgame\nisready","readyok")
                return exchange(p,"position fen "+fen+"\ngo nodes 400000"+(" searchmoves "+forced if forced else ""),"bestmove ")
            best=search()[-1].split()[1];scores={}
            for m in dict.fromkeys([move,best]):
                lines=search(m);assert lines[-1].split()[1]==m
                exact=next(s for s in reversed(lines) if " wdl " in s and " pv "+m in s and "lowerbound" not in s and "upperbound" not in s)
                w,d,l=map(int,re.search(r" wdl (\d+) (\d+) (\d+)",exact).groups());assert w+d+l==1000
                scores[m]=(2*w+d)/20
            return {"engine":identity,"best":best,"r9":move,"value":scores,"nodes":400000}
        finally:
            timer.cancel()
            if p.poll() is None:p.terminate()
def serve(page,binary,port):
    class Handler(BaseHTTPRequestHandler):
        def send_bytes(self,code,mime,body):
            self.send_response(code);self.send_header("Content-Type",mime);self.send_header("Content-Length",str(len(body)))
            self.send_header("Cache-Control","no-store");self.end_headers();self.wfile.write(body)
        def do_GET(self):
            if self.path!="/":return self.send_error(404)
            self.send_bytes(200,"text/html; charset=utf-8",page.read_bytes().replace(b'<html lang="en">', b'<html lang="en" data-r9-judge="stockfish19">', 1))
        def do_POST(self):
            origin="http://127.0.0.1:"+str(self.server.server_port)
            if self.path!="/api/audyt" or self.headers.get("Origin")!=origin or self.headers.get("Host")!=origin.split("//")[1]:return self.send_error(403)
            try:
                length=int(self.headers.get("Content-Length","0"))
                if not 0<length<=1024:raise ValueError("Invalid position payload size")
                message=json.loads(self.rfile.read(length));result=audit(binary,message["fen"],message["move"])
                self.send_bytes(200,"application/json",json.dumps(result).encode())
            except (KeyError,TypeError,ValueError,StopIteration,AssertionError,RuntimeError,OSError):
                self.send_bytes(400,"application/json",json.dumps({"error":"Could not independently evaluate this move."}).encode())
        def log_message(self,*args):pass
    with HTTPServer(("127.0.0.1",port),Handler) as host:
        print(f"R9 and independent referee: http://127.0.0.1:{host.server_port}/",flush=True)
        print("Stop the server with Ctrl+C in this terminal.",flush=True)
        try:host.serve_forever()
        except KeyboardInterrupt:pass
if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--page",type=Path,default=HERE/"index.html")
    parser.add_argument("--port",type=int,default=0)
    args=parser.parse_args()
    binary=os.environ.get("R9_STOCKFISH") or shutil.which("stockfish") or "/opt/homebrew/Cellar/stockfish/19/bin/stockfish"
    if not Path(binary).is_file() or not args.page.is_file():raise SystemExit("A local Stockfish 19 binary and the standalone HTML demo are required.")
    serve(args.page,binary,args.port)
