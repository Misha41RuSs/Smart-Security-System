#include "policy.h"
void path_observe(path_t *s,bool good) {
    if(good) {
        s->misses=0;
        if(s->hits<2) s->hits++;
        if(s->hits==2) s->backup=false;
    } else {
        s->hits=0;
        if(s->misses<2) s->misses++;
        if(s->misses==2) s->backup=true;
    }
}
int oldest(const index_t *index,int first,int limit,const int chosen[],int n) {
    int best=-1;
    for(int i=first;i<limit;i++) {
        if(!index[i].boot) continue;
        int j=0;
        while(j<n && chosen[j]!=i) j++;
        if(j<n) continue;
        if(best<0 || index[i].boot<index[best].boot ||
           (index[i].boot==index[best].boot && index[i].seq<index[best].seq)) best=i;
    }
    return best;
}
