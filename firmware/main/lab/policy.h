#pragma once
#include <stdbool.h>
#include <stdint.h>
#define LAB_ALERTS 64
#define LAB_CAP 192
#define LAB_BATCH 8
#define LAB_PERIOD 3000
#define LAB_TIMEOUT 2000
#define LAB_DEADLINE 15000
typedef struct { unsigned misses, hits; bool backup; } path_t;
void path_observe(path_t *state, bool good);
typedef struct {
    uint32_t boot, seq;
    int64_t uptime, utc;
    uint8_t id[16], packet[18], kind, clock;
} record_t;
typedef struct {uint32_t boot,seq;} index_t;
int oldest(const index_t *index, int first,int limit,const int chosen[],int n);
