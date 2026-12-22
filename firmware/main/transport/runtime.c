#include "runtime.h"
#include "lwip/ip4_addr.h"
#include "mbedtls/x509_crt.h"
#include <stdlib.h>
#include <string.h>

connection_profile_t profile = { .period=5, .relay=1, .local=1 };

static bool local_ip(const char *text, uint8_t *out) {
    ip4_addr_t ip;
    char canonical[16];
    if(!ip4addr_aton(text,&ip) || !ip4addr_ntoa_r(&ip,canonical,sizeof(canonical)) ||
       strcmp(canonical,text)) return false;
    uint8_t a=ip4_addr1(&ip), b=ip4_addr2(&ip);
    if(!(a==10 || (a==172 && b>=16 && b<=31) || (a==192 && b==168))) return false;
    if(out) memcpy(out,&ip.addr,4);
    return true;
}

static bool field(const cJSON *root, const char *key, char *out, size_t cap) {
    const char *value=cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(root,key));
    if(!value || !*value || strlen(value)>=cap) return false;
    strcpy(out,value);
    return true;
}

static bool flag(const cJSON *root, const char *name, uint8_t *out) {
    char v[2];
    if(!field(root,name,v,sizeof(v)) || (v[0]!='0' && v[0]!='1')) return false;
    *out=v[0]=='1';
    return true;
}

static bool certificate(const cJSON *root, char *out, size_t cap) {
    if(!field(root,"ca",out,cap) || strncmp(out,"-----BEGIN CERTIFICATE-----",27)) return false;
    mbedtls_x509_crt crt;
    mbedtls_x509_crt_init(&crt);
    bool ok=mbedtls_x509_crt_parse(&crt,(const unsigned char *)out,strlen(out)+1)==0 && !crt.next;
    mbedtls_x509_crt_free(&crt);
    return ok;
}

bool profile_update(connection_profile_t *next, const cJSON *root, bool account, const char *url) {
    char mode[10];
    if(!field(root,"mode",mode,sizeof(mode))) return false;
    if(!strcmp(mode,"account")) {
        next->lab=0;
        if(!account) return !cJSON_HasObjectItem(root,"ca");
        memset(next->account_ca,0,sizeof(next->account_ca));
        if(!cJSON_HasObjectItem(root,"ca")) return true;
        char ip[16]={0};
        size_t n=strcspn(url+8,":/");
        if(!n || n>=sizeof(ip)) return false;
        memcpy(ip,url+8,n);
        return local_ip(ip,NULL) && certificate(root,next->account_ca,sizeof(next->account_ca));
    }
    if(strcmp(mode,"lab") || account) return false;
    next->lab=1;
    char role[2], period[4], *end;
#ifdef SECURITY_CLIMATE_NODE
    const char expected='B';
#else
    const char expected='A';
#endif
    if(!field(root,"role",role,sizeof(role)) || role[0]!=expected ||
       !field(root,"labHost",next->primary,sizeof(next->primary)) ||
       !field(root,"localHost",next->backup,sizeof(next->backup)) ||
       !local_ip(next->primary,NULL) || !local_ip(next->backup,NULL) ||
       !flag(root,"relay",&next->relay) || !flag(root,"local",&next->local) ||
       !field(root,"period",period,sizeof(period))) return false;
    long seconds=strtol(period,&end,10);
    if(*end || seconds<1 || seconds>255) return false;
    next->period=(uint8_t)seconds;
    // Credentials must be replaced as one set, never mixed with an older CA.
    if(cJSON_HasObjectItem(root,"key") || cJSON_HasObjectItem(root,"pair") || cJSON_HasObjectItem(root,"ca")) {
        if(!field(root,"key",next->key,sizeof(next->key)) ||
           !field(root,"pair",next->pair,sizeof(next->pair)) ||
           !certificate(root,next->ca,sizeof(next->ca))) return false;
    }
    const char *hex="0123456789abcdef";
    return *next->ca && strspn(next->key,hex)==64 && strspn(next->pair,hex)==32;
}

// v2 extends c005 with nonsecret capabilities, period and addresses only.
void profile_status(uint8_t *bytes) {
    bytes[0]=2;
    bytes[4]=profile.lab | (profile.relay<<1) | (profile.local<<2) | ((*profile.key!=0)<<3);
#ifdef SECURITY_CLIMATE_NODE
    bytes[4]|=16;
#endif
    bytes[5]=profile.period;
    local_ip(profile.primary,bytes+6);
    local_ip(profile.backup,bytes+10);
}
