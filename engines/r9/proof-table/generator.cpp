// Copyright 2026 The Grounded Chess Authors
// SPDX-License-Identifier: Apache-2.0

// Exact distance in plies to checkmate with king and rook/queen against a lone king.
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <fstream>
#include <iostream>
#include <limits>
#include <queue>
#include <stdexcept>
#include <vector>
using namespace std;
constexpr int states=64*64*64*2, invalid=255, draw=254, captured=-1;
int id(int k,int p,int d,int weak){return (((k*64+p)*64+d)*2+weak);}
bool adjacent(int a,int b){return max(abs(a%8-b%8),abs(a/8-b/8))<=1;}
bool attacks(int p,int d,int k,bool queen){
    int dx=d%8-p%8,dy=d/8-p/8;
    if(dx!=0 && dy!=0 && (!queen||abs(dx)!=abs(dy)))return false;
    int step=(dx>0)-(dx<0)+8*((dy>0)-(dy<0));
    if(!step)return false;
    for(int s=p+step;s!=d;s+=step)if(s==k)return false;
    return true;
}
template<class F>void children(int k,int p,int d,int weak,bool queen,F visit){
    const int royal=weak?d:k;
    for(int dx=-1;dx<=1;dx++)for(int dy=-1;dy<=1;dy++){
        int x=royal%8+dx,y=royal/8+dy,n=8*y+x;
        if((!dx&&!dy)||x<0||y<0||x>7||y>7||adjacent(n,weak?k:d))continue;
        if(weak){if(n==p)visit(captured);else if(!attacks(p,n,k,queen))visit(id(k,p,n,0));}
        else if(n!=p)visit(id(n,p,d,1));
    }
    if(weak)return;
    for(int dx=-1;dx<=1;dx++)for(int dy=-1;dy<=1;dy++){
        if((!dx&&!dy)||(!queen&&dx&&dy))continue;
        for(int x=p%8+dx,y=p/8+dy;x>=0&&x<8&&y>=0&&y<8;x+=dx,y+=dy){
            int to=8*y+x;if(to==k||to==d)break;
            visit(id(k,to,d,1));
        }
    }
}
void generate(bool queen,ofstream& out){
    vector<uint8_t> distance(states,invalid),remaining(states);
    vector<vector<int>> parents(states);
    queue<int> solved;
    for(int k=0;k<64;k++)for(int p=0;p<64;p++)for(int d=0;d<64;d++)for(int weak=0;weak<2;weak++){
        if(k==p||p==d||adjacent(k,d)||(!weak&&attacks(p,d,k,queen)))continue;
        int root=id(k,p,d,weak);distance[root]=draw;
        children(k,p,d,weak,queen,[&](int n){remaining[root]++;if(n!=captured)parents[n].push_back(root);});
        if(!remaining[root]&&weak&&attacks(p,d,k,queen)){distance[root]=0;solved.push(root);}
    }
    while(!solved.empty()){
        int child=solved.front();solved.pop();
        for(int prev:parents[child]){
            if(distance[prev]!=draw)continue;
            if(!(prev&1)||!--remaining[prev]){
                distance[prev]=distance[child]+1;solved.push(prev);
            }
        }
    }
    array<int,10> kings={0,1,2,3,9,10,11,18,19,27};
    for(int k:kings)for(int p=0;p<64;p++)for(int d=0;d<64;d++)for(int weak=0;weak<2;weak++)
        out.put(static_cast<char>(distance[id(k,p,d,weak)]));
    int wins=0,draws=0,longest=0;
    for(int v:distance)if(v==draw)draws++;else if(v<draw){wins++;longest=max(longest,v);}
    cout<<(queen?"KQK":"KRK")<<" wins "<<wins<<" draws "<<draws<<" max plies "<<longest<<"\n";
}
int main(int argc,char**argv){
    if(argc!=2)return 2;
    ofstream out(argv[1],ios::binary);generate(false,out);generate(true,out);
    return out.good()?0:1;
}
