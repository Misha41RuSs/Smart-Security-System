#include <assert.h>
#include <stdio.h>
#include "policy.h"
int main(void) {
    path_t p={0};
    path_observe(&p,false);assert(!p.backup);
    path_observe(&p,true);assert(!p.misses);
    path_observe(&p,false);path_observe(&p,false);assert(p.backup);
    path_observe(&p,true);assert(p.backup);
    path_observe(&p,false);assert(p.backup && !p.hits);
    path_observe(&p,true);path_observe(&p,true);assert(!p.backup);
    index_t slots[LAB_CAP]={0};
    int used[8]={0};
    assert(oldest(slots,0,LAB_CAP,used,0)==-1);
    slots[63]=(index_t){2,1};slots[0]=(index_t){3,1};slots[4]=(index_t){2,3};
    slots[64]=(index_t){1,2};
    assert(oldest(slots,LAB_ALERTS,LAB_CAP,used,0)==64);
    assert(oldest(slots,0,LAB_ALERTS,used,0)==63);
    used[0]=63;
    assert(oldest(slots,0,LAB_ALERTS,used,1)==4);
    printf("Policy tests passed\n");
}
