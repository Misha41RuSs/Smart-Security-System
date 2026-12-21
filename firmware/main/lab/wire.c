#include "wire.h"
#include "mbedtls/md.h"
#include "mbedtls/constant_time.h"
#include "esp_timer.h"
#include "node_clock.h"
#include <stdio.h>
#include <string.h>
#include <inttypes.h>

int64_t lab_now(void) {return esp_timer_get_time()/1000;}
void hex_encode(char *out,const uint8_t *input,int n) {
    static const char digits[]="0123456789abcdef";
    for(int i=0;i<n;i++) {
        *out++=digits[input[i]>>4]; *out++=digits[input[i]&15];
    }
    *out=0;
}
static bool mac(const char *text,size_t n,char out[65]) {
    uint8_t bytes[32];
    int rc=mbedtls_md_hmac(mbedtls_md_info_from_type(MBEDTLS_MD_SHA256),
        (const uint8_t*)LAB_KEY,strlen(LAB_KEY),(const uint8_t*)text,n,bytes);
    if(rc) return false;
    hex_encode(out,bytes,32);
    return true;
}
bool sign_text(char *frame,size_t cap) {
    size_t n=strlen(frame);
    if(n+66>cap || !mac(frame,n,frame+n+1)) return false;
    frame[n]='|';
    return true;
}
int item_text(char *line,size_t cap,const record_t *item) {
    static const char *names[]={"SAMPLE","DISTANCE","LIGHT","OVERHEAT","TEST"};
    static const char *sources[]={"UNKNOWN","RTC","PHONE","SERVER","SNTP"};
    if(item->kind>=5 || item->clock>=5) return -1;
    char id[33],packet[37];
    hex_encode(id,item->id,16);
    hex_encode(packet,item->packet,18);
    return snprintf(line,cap,"%s.%"PRIu32".%"PRId64".%"PRId64".%s.%s.%s",
             id,item->boot,item->uptime,item->utc,sources[item->clock],names[item->kind],packet);
}
int check_ack(const char *ack,const char *tag,char target,int64_t started) {
    const char *end=strrchr(ack,'|');
    char expected[65],echo[65],role;
    unsigned conflicts;
    int64_t utc;
    int n=0;
    if(!end || strlen(end+1)!=64 || !mac(ack,end-ack,expected) ||
       mbedtls_ct_memcmp(expected,end+1,64)!=0) return -1;
    if(sscanf(ack,"%c|"HEX64"|%u|%"SCNd64"%n",&role,echo,&conflicts,&utc,&n)!=4 ||
       ack+n!=end || role!=target || strcmp(echo,tag) || conflicts>255) return -1;
    node_clock_from_server(utc,lab_now()-started);
    return (int)conflicts;
}
