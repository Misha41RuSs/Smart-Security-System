#pragma once
#include "lab.h"
#include "policy.h"
#include "lab_config.h"
#ifdef SECURITY_CLIMATE_NODE
#define SOURCE "B"
#else
#define SOURCE "A"
#endif
#define FRAME_SIZE 1536
#define RESP_SIZE 168
#define PEER_SIZE (FRAME_SIZE+28)
#define HEX64 "%64[0-9a-f]"
int64_t lab_now(void);
void hex_encode(char *out,const uint8_t *input,int n);
bool sign_text(char *frame,size_t cap);
int item_text(char *line,size_t cap,const record_t *item);
int check_ack(const char *ack,const char *tag,char target,int64_t started);
bool network_init(const char *host);
bool request(char target,const char *frame,char *response,int timeout);
void peer_prepare(void);
bool peer_exchange(const char *frame,char *response);
void peer_serve(bool online);
bool peer_pending(void);
void peer_release(void);
