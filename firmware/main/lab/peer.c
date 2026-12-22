#include "wire.h"
#include "host/ble_hs.h"
#include "mbedtls/gcm.h"
#include "esp_random.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include <stdatomic.h>
#include <string.h>
#include <stdio.h>

// Only A originates, only B forwards, never commands. The B link key is separate
// from A's application key. A only accepts a receipt bound to its fresh request.
static uint8_t bytes[PEER_SIZE];
_Static_assert(sizeof(LAB_PAIR)==33,"expected 32-byte link key");
static bool crypt_frame(bool enc,const uint8_t *src,uint8_t *dst,size_t n) {
    mbedtls_gcm_context g;
    mbedtls_gcm_init(&g);
    int rc=mbedtls_gcm_setkey(&g,MBEDTLS_CIPHER_ID_AES,(const uint8_t*)LAB_PAIR,256);
    if(!rc && enc) {
        esp_fill_random(dst,12);
        rc=mbedtls_gcm_crypt_and_tag(&g,MBEDTLS_GCM_ENCRYPT,n,dst,12,NULL,0,src,dst+28,16,dst+12);
    } else if(!rc) {
        rc=mbedtls_gcm_auth_decrypt(&g,n,src,12,NULL,0,src+12,16,src+28,dst);
    }
    mbedtls_gcm_free(&g);
    return rc==0;
}
#ifdef SECURITY_CLIMATE_NODE
static char inbound[FRAME_SIZE+68],answer[RESP_SIZE];
static atomic_uint used;
static atomic_int state; // 0 assembling, 1 complete, 2 processing, 3 reply available
void peer_ready(uint8_t addr) {}
void peer_prepare(void) {}
void peer_release(void) {}
void peer_reset(void) {
    if(state!=2) {state=0; used=0;}
}
bool peer_link_active(void) {return false;} // B sees incoming links through gap_event.
bool peer_pending(void) {return state==1;}
int peer_access(uint16_t conn,uint16_t attr,struct ble_gatt_access_ctxt *ctx,void *arg) {
    if(!RELAY_ENABLED) return BLE_ATT_ERR_UNLIKELY;
    if(ctx->op==BLE_GATT_ACCESS_OP_READ_CHR) {
        const char *s=state==3?answer:"-";
        return os_mbuf_append(ctx->om,s,strlen(s))?BLE_ATT_ERR_INSUFFICIENT_RES:0;
    }
    uint8_t pkt[248];
    uint16_t n=OS_MBUF_PKTLEN(ctx->om);
    if(n<4 || n>sizeof(pkt) || ble_hs_mbuf_to_flat(ctx->om,pkt,sizeof(pkt),NULL))
        return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
    if(state==2 || state==1) return BLE_ATT_ERR_INSUFFICIENT_RES;
    size_t off=pkt[0]+256u*pkt[1];
    if(!off) {used=0;state=0;}
    if(off!=used || used+n-3>sizeof(bytes) || state!=0) return BLE_ATT_ERR_INVALID_OFFSET;
    memcpy(bytes+used,pkt+3,n-3);
    used+=n-3;
    if(pkt[2]) state=1;
    return 0;
}
void peer_serve(bool online) {
    int ready=1;
    if(!atomic_compare_exchange_strong(&state,&ready,2)) return;
    size_t n=used;
    strcpy(answer,"!");
    if(online && n>28 && n<sizeof(bytes) && crypt_frame(false,bytes,(uint8_t*)inbound+2,n-28)) {
        inbound[0]='B';inbound[1]='|';inbound[n-26]=0;
        if(!strncmp(inbound,"B|2|A|C|",8) && sign_text(inbound,sizeof(inbound))) {
            printf("VKR RELAY B %lld %u\n",lab_now(),(unsigned)n);
            if(!request('C',inbound,answer,LAB_TIMEOUT)) strcpy(answer,"!");
        }
    }
    state=3;
}
#else
extern void phone_advertise(void);
static const ble_uuid128_t uuid=BLE_UUID128_INIT(0xce,0x1b,0x31,0x96,0x73,0x2f,0x67,0x9c,
                                                  0x99,0x4e,0x92,0xcc,0x06,0xc0,0x1f,0xd9);
static atomic_int conn=BLE_HS_CONN_HANDLE_NONE,handle;
static atomic_bool synced,connecting;
static uint8_t addr_type;
static SemaphoreHandle_t done;
static atomic_uint ticket;
static int result;
static char answer[RESP_SIZE];
static atomic_int mtu;
static void terminate(void) {
    handle=0;
    if(conn!=BLE_HS_CONN_HANDLE_NONE) ble_gap_terminate(conn,BLE_ERR_REM_USER_CONN_TERM);
}
void peer_release(void) {
    if(conn!=BLE_HS_CONN_HANDLE_NONE) terminate();
    else if(synced && ble_gap_disc_active()) {ble_gap_disc_cancel();connecting=false;phone_advertise();}
}
void peer_reset(void) {
    handle=0;conn=BLE_HS_CONN_HANDLE_NONE;connecting=false;ticket++;
}
void peer_ready(uint8_t addr) {
    if(!done) done=xSemaphoreCreateBinary();
    addr_type=addr;synced=done!=NULL;
}
static int found(uint16_t c,const struct ble_gatt_error *err,const struct ble_gatt_chr *chr,void *arg) {
    if(c!=conn) return 0;
    if(!err->status && chr) handle=chr->val_handle;
    else if(err->status!=BLE_HS_EDONE || !handle) terminate();
    return 0;
}
static int negotiated(uint16_t c,const struct ble_gatt_error *err,uint16_t size,void *arg) {
    if(c!=conn) return 0;
    mtu=size;
    if(err->status || size<RESP_SIZE+1 || ble_gattc_disc_chrs_by_uuid(c,1,UINT16_MAX,&uuid.u,found,NULL))
        terminate();
    return 0;
}
static int peer_gap(struct ble_gap_event *e,void *arg) {
    if(e->type==BLE_GAP_EVENT_DISC) {
        struct ble_hs_adv_fields f;
        if(!ble_hs_adv_parse_fields(&f,e->disc.data,e->disc.length_data) &&
           f.name_len==8 && !memcmp(f.name,"ESP32-CL",8)) {
            if(ble_gap_disc_cancel()==0 && ble_gap_connect(addr_type,&e->disc.addr,1800,NULL,peer_gap,NULL)) {
                connecting=false;phone_advertise();
            }
        }
    } else if(e->type==BLE_GAP_EVENT_CONNECT && e->connect.status==0) {
        conn=e->connect.conn_handle;connecting=false;
        if(ble_gattc_exchange_mtu(conn,negotiated,NULL)) terminate();
    } else if(e->type==BLE_GAP_EVENT_DISCONNECT || e->type==BLE_GAP_EVENT_CONNECT ||
              e->type==BLE_GAP_EVENT_DISC_COMPLETE) {
        peer_reset();phone_advertise();
    }
    return 0;
}
void peer_prepare(void) {
#ifdef VKR_UNIFIED
    // Allow reconfiguration after a network move even when A cannot reach C.
    if(lab_now()<12000) return;
#endif
    if(!synced || connecting || conn!=BLE_HS_CONN_HANDLE_NONE || !ble_gap_adv_active()) return;
    if(ble_gap_adv_stop()) return;
    connecting=true;
    struct ble_gap_disc_params params={.passive=1,.filter_duplicates=1,.itvl=0x40,.window=0x30};
    if(ble_gap_disc(addr_type,1500,&params,peer_gap,NULL)) {connecting=false;phone_advertise();}
}
static int completed(uint16_t c,const struct ble_gatt_error *err,struct ble_gatt_attr *a,void *arg) {
    if((uintptr_t)arg!=ticket || c!=conn) return 0;
    result=err->status;
    if(!result && a && a->om) {
        uint16_t n=OS_MBUF_PKTLEN(a->om);
        if(n>=sizeof(answer) || ble_hs_mbuf_to_flat(a->om,answer,sizeof(answer)-1,NULL))
            result=-1;
        else answer[n]=0;
    }
    xSemaphoreGive(done);
    return 0;
}
static bool operation(uint8_t *p,size_t n,int64_t until) {
    if(!handle || lab_now()>=until) return false;
    uintptr_t id=++ticket;
    xSemaphoreTake(done,0);
    int rc=p?ble_gattc_write_flat(conn,handle,p,n,completed,(void*)id):
             ble_gattc_read(conn,handle,completed,(void*)id);
    int64_t left=until-lab_now();
    if(rc || left<=0 || xSemaphoreTake(done,pdMS_TO_TICKS(left))!=pdTRUE || result) {
        ticket++;terminate();return false;
    }
    return true;
}
bool peer_exchange(const char *msg,char *out) {
    if(!handle) {peer_prepare();return false;}
    size_t n=strlen(msg);
    if(n>=FRAME_SIZE || !crypt_frame(true,(const uint8_t*)msg,bytes,n)) return false;
    n+=28;
    int64_t until=lab_now()+2000;
    for(size_t off=0;off<n;) {
        uint8_t block[248];
        size_t len=mtu-6;
        if(len>sizeof(block)-3) len=sizeof(block)-3;
        if(len>n-off) len=n-off;
        block[0]=off;block[1]=off>>8;block[2]=off+len==n;
        memcpy(block+3,bytes+off,len);
        if(!operation(block,len+3,until)) return false;
        off+=len;
    }
    printf("VKR BLE A %lld %u\n",lab_now(),(unsigned)n);
    while(lab_now()<until) {
        vTaskDelay(pdMS_TO_TICKS(80));
        answer[0]=0;
        if(!operation(NULL,0,until) || answer[0]=='!') return false;
        if(answer[0]=='C') {strcpy(out,answer);return true;}
    }
    return false;
}
bool peer_link_active(void) {return conn!=BLE_HS_CONN_HANDLE_NONE;}
bool peer_pending(void) {return false;}
void peer_serve(bool online) {}
#endif
