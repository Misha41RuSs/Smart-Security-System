#include "wire.h"
#include "driver/uart.h"
#include "esp_system.h"
#include "node_clock.h"
#include "security_ble.h"
#include "nvs.h"
#include "esp_log.h"
#include "esp_random.h"
#include "esp_heap_caps.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include <stdio.h>
#include <string.h>
#include <stdatomic.h>

#define TAG "lab"
_Static_assert(sizeof(record_t)<=96,"record size");
static SemaphoreHandle_t mutex;
static nvs_handle_t store;
static index_t slots[LAB_CAP];
static uint32_t boot,serial,attempt,lost;
static int count[2];
static bool invalid,have;
static uint8_t latest[18];
static atomic_bool enabled, direct_ok, reserve, isolated, ready;
#ifdef VKR_DIRECT_ONLY
static atomic_bool direct_only=true;
#else
static atomic_bool direct_only;
#endif
static atomic_uint prepare_link;
static atomic_bool phone_mode;
void lab_configured(void) {ready=true;}
static atomic_int priority=1, synthetic, sample_on=1;
static atomic_uint issued,answered;
static int64_t next_test;
static char frame[FRAME_SIZE],reply[RESP_SIZE];
static int selected[LAB_BATCH];

static void key(int slot,char out[12]) {snprintf(out,12,"r%03d",slot);}
static bool fetch(int slot,record_t *r) {
    char k[12]; key(slot,k);
    size_t n=sizeof(*r);
    return nvs_get_blob(store,k,r,&n)==ESP_OK && n==sizeof(*r);
}
static unsigned clock_index(void) {
    const char *s=node_clock_source();
    return !strcmp(s,"RTC")?1:!strcmp(s,"PHONE")?2:!strcmp(s,"SERVER")?3:!strcmp(s,"SNTP")?4:0;
}
// Caller holds mutex. GEN is deliberately emitted even for a rejected event.
static void capture(int kind) {
    record_t r={.kind=kind,.boot=boot,.seq=++serial,.uptime=lab_now(),.utc=node_clock_now_ms()};
    r.clock=r.utc?clock_index():0;
    memcpy(r.packet,latest,18);
    esp_fill_random(r.id,16);
    char line[162];
    if(item_text(line,sizeof(line),&r)<=0) return;
    printf("VKR GEN " SOURCE " %s\n",line);
    int end=kind?LAB_ALERTS:LAB_CAP;
    int slot=kind?0:LAB_ALERTS;
    while(slot<end && slots[slot].boot) slot++;
    if(slot==end) {
        lost++;
        if(nvs_set_u32(store,"lost",lost)!=ESP_OK || nvs_commit(store)!=ESP_OK) invalid=true;
        printf("VKR DROP " SOURCE " %.32s FULL\n",line);
        return;
    }
    char k[12]; key(slot,k);
    if(nvs_set_blob(store,k,&r,sizeof(r))!=ESP_OK || nvs_commit(store)!=ESP_OK) {
        invalid=true;
        printf("VKR DROP " SOURCE " %.32s STORAGE\n",line);
        return;
    }
    slots[slot]=(index_t){boot,r.seq};
    count[kind?0:1]++;
}
void lab_sample(const uint8_t packet[18],uint8_t rising) {
    if(!enabled) return;
    xSemaphoreTake(mutex,portMAX_DELAY);
#ifdef VKR_PLAIN_TEST
    latest[0]=1;
    latest[1]=packet[1]&SECURITY_CLIMATE_ONLY;
#else
    memcpy(latest,packet,18);
#endif
    have=true;
#ifndef VKR_PLAIN_TEST
    if(rising&SECURITY_TOO_CLOSE) capture(1);
    if(rising&SECURITY_BRIGHT) capture(2);
    if(rising&SECURITY_OVERHEAT) capture(3);
#endif
    xSemaphoreGive(mutex);
}
void lab_status(uint8_t status[4]) {
    if(!enabled) {status[1]|=8;return;}
    xSemaphoreTake(mutex,portMAX_DELAY);
    status[1]|=(direct_ok?4:0)|(invalid?8:0);
    status[2]=count[0]; status[3]=lost>255?255:lost;
    xSemaphoreGive(mutex);
}
static atomic_bool wifi_paused, relay_paused;
bool lab_wifi_paused(void) {return wifi_paused;}
bool lab_relay_active(void) {return RELAY_CONFIGURED && !relay_paused;}

// Console clients send complete lines. Preserve legacy non-LAB commands
// terminated by an idle gap, but never execute a partial UI command.
int lab_uart_line(uint8_t *data,size_t capacity) {
    size_t n=0;
    bool bad=false;
    for(;;) {
        uint8_t c;
        if(uart_read_bytes(UART_NUM_0,&c,1,pdMS_TO_TICKS(200))!=1) {
            if(n && !bad && !(n>=6 && !memcmp(data,"LAB UI",6))) break;
            if(!n && !bad) return 0;
            bad=true;
            continue;
        }
        if(c=='\n') break;
        if(c=='\r') continue;
        if(!c || n+1>=capacity) bad=true;
        if(!bad) data[n++]=c;
    }
    data[n]=0;
    return bad?0:(int)n;
}

static void panel_status(void) {
    printf("VKR PANEL " SOURCE " 1 %d %d %d %d %d %d %d %lu\n",
           (int)wifi_paused,(int)RELAY_CONFIGURED,(int)RELAY_ENABLED,(int)isolated,
           (int)direct_only,count[0],count[1],(unsigned long)lost);
}

// No raw console passthrough. An explicit role prevents crossed USB cables
// from applying an action to the other board. Called under the journal mutex.
static void ui_command(const char *text) {
    char token[9],action[16],tail;
    unsigned offset;
    if(sscanf(text,"LAB UI " SOURCE " %8[0-9a-f] %15[A-Z_] %u%c",
              token,action,&offset,&tail)!=3 || strlen(token)!=8) return;
    const char *result="OK";
    bool restart=false;
    if(!strcmp(action,"WIFI_OFF")) wifi_paused=true;
    else if(!strcmp(action,"WIFI_ON")) wifi_paused=false;
    else if(!strcmp(action,"BLE_OFF")) relay_paused=true;
    else if(!strcmp(action,"BLE_ON")) {
        if(!RELAY_CONFIGURED) result="PROFILE";
        else relay_paused=false;
    } else if(!strcmp(action,"RESTORE")) {
        wifi_paused=false;relay_paused=false;isolated=false;
#ifndef VKR_DIRECT_ONLY
        direct_only=false;phone_mode=false;
#endif
    } else if(!strcmp(action,"RESTART")) {
        if(!have || (latest[1]&(SECURITY_ARMED|SECURITY_SIREN))) result="BUSY";
        else restart=true;
#ifndef SECURITY_CLIMATE_NODE
    } else if(!strcmp(action,"TEST")) {
        if(!have || (latest[1]&(SECURITY_ARMED|SECURITY_SIREN))) result="BUSY";
        else if(count[0]>=LAB_ALERTS) result="FULL";
        else {
            int before=count[0];
            capture(4);
            if(count[0]==before) result="STORAGE";
        }
#endif
    } else if(!strcmp(action,"QUEUE") && offset<LAB_CAP) {
        // Page by physical slot. The next page resumes after the last slot.
        int next=-1,rows=0;
        for(int i=offset;i<LAB_CAP;i++) {
            if(!slots[i].boot) continue;
            if(rows==12) {next=i;break;}
            record_t r;
            char item[162];
            if(!fetch(i,&r) || item_text(item,sizeof(item),&r)<=0) {result="STORAGE";break;}
            printf("VKR ROW " SOURCE " %s %s\n",token,item);
            rows++;
        }
        printf("VKR PAGE " SOURCE " %s %d %d\n",token,next,rows);
    } else result="UNKNOWN";
    panel_status();
    printf("VKR DONE " SOURCE " %s %s\n",token,result);
    if(restart) {
        fflush(stdout);
        uart_wait_tx_done(UART_NUM_0,pdMS_TO_TICKS(100));
        esp_restart();
    }
}

bool lab_command(const char *text) {
    if(!enabled || strncmp(text,"LAB ",4)) return false;
    int n;
    xSemaphoreTake(mutex,portMAX_DELAY);
    if(!strncmp(text+4,"UI ",3)) {
        ui_command(text);
        xSemaphoreGive(mutex);
        return true;
    }
    if(!strncmp(text+4,"FIFO",4)) priority=0;
    else if(!strncmp(text+4,"DEADLINE",8)) priority=1;
    else if(!strncmp(text+4,"DIRECT",6)) direct_only=true;
    else if(!strncmp(text+4,"AUTO",4)) {direct_only=false;phone_mode=false;}
    else if(!strncmp(text+4,"PHONE",5)) {direct_only=true;phone_mode=true;}
    else if(!strncmp(text+4,"ISOLATE",7)) isolated=true;
    else if(!strncmp(text+4,"ONLINE",6)) isolated=false;
    else if(sscanf(text+4,"SAMPLE %d",&n)==1) sample_on=n!=0;
#ifndef SECURITY_CLIMATE_NODE
    else if(sscanf(text+4,"TEST %d",&n)==1 && n>=0 && n<=10000) {synthetic=n;next_test=lab_now();}
    else if(sscanf(text+4,"BURST %d",&n)==1 && n>=1 && n<=100 && have)
        for(int i=0;i<n;i++) capture(4);
#endif
    printf("VKR CONFIG " SOURCE " priority=%d isolated=%d tests=%d samples=%d\n",
           (int)priority,(int)isolated,(int)synthetic,(int)sample_on);
    xSemaphoreGive(mutex);
    return true;
}

static int choose(void) {
    int n=0;
    if(priority && count[0]) {
        int64_t now=lab_now(),utc=node_clock_now_ms();
        int best=-1;
        for(int i=0;i<LAB_ALERTS;i++) if(slots[i].boot) {
            record_t r;
            if(!fetch(i,&r)) {invalid=true;continue;}
            if(r.boot!=boot && (!r.utc || !utc)) continue;
            int64_t age=r.boot==boot?now-r.uptime:utc-r.utc;
            if(age<0 || age+250>LAB_DEADLINE) continue;
            if(best<0 || r.boot<slots[best].boot || (r.boot==slots[best].boot && r.seq<slots[best].seq)) best=i;
        }
        if(best>=0) selected[n++]=best;
    }
    for(int q=0;q<2;q++) while(n<LAB_BATCH) {
        int i=oldest(slots,q?LAB_ALERTS:0,q?LAB_CAP:LAB_ALERTS,selected,n);
        if(i<0) break;
        selected[n++]=i;
    }
    return n;
}
static int prepare(char target,char mode) {
    uint8_t random[8];char nonce[17];
    esp_fill_random(random,8); hex_encode(nonce,random,8);
    xSemaphoreTake(mutex,portMAX_DELAY);
    int n=mode=='D'?choose():0;
    if(!n && mode=='D') mode='P';
    int len=snprintf(frame,sizeof(frame),"2|" SOURCE "|%c|%c|%lu|%lu|%s|",
        target,mode,(unsigned long)boot,(unsigned long)++attempt,nonce);
    for(int i=0;i<n;i++) {
        record_t r;
        if(!fetch(selected[i],&r)) {invalid=true;n=-1;break;}
        if(i) frame[len++]=',';
        int k=item_text(frame+len,sizeof(frame)-len,&r);
        if(k<=0 || k>=sizeof(frame)-len) {n=-1;break;}
        len+=k;
    }
    xSemaphoreGive(mutex);
    if(n<0 || !sign_text(frame,sizeof(frame))) return -1;
    return n;
}
// A successful probe is not a delivery. Expose recent data receipts only.
static int64_t last_receipt;
static char last_route;
uint8_t lab_recent_reserve(void) {
    if(!enabled) return 0;
    xSemaphoreTake(mutex,portMAX_DELAY);
    char route=lab_now()-last_receipt<=10000 ? last_route : 0;
    xSemaphoreGive(mutex);
    return route=='B'?64:route=='L'?128:0;
}
static bool send_batch(char route,char mode) {
    char target=route=='B'?'C':route;
    int n=prepare(target,mode);
    if(n<0 || isolated || !ready) return false;
    int64_t start=lab_now();
    const char *tag=strrchr(frame,'|')+1;
    printf("VKR TX " SOURCE " %lld %c %lu %d %u %s\n",start,route,(unsigned long)attempt,n,(unsigned)strlen(frame),tag);
    bool ok=route=='B'?peer_exchange(frame,reply):request(target,frame,reply,LAB_TIMEOUT);
    int flags=ok?check_ack(reply,tag,target,start):-1;
    printf("VKR RX " SOURCE " %lld %c %lu %d %lld %u\n",lab_now(),route,(unsigned long)attempt,
           flags,lab_now()-start,ok?(unsigned)strlen(reply):0);
    if(flags<0) return false;
    xSemaphoreTake(mutex,portMAX_DELAY);
    for(int i=0;i<n;i++) {
        int slot=selected[i]; char k[12],id[33];key(slot,k);
        record_t r;
        if(!fetch(slot,&r)) {invalid=true; continue;}
        hex_encode(id,r.id,16);
        // Keep disputed records outside the transmit queue; both copies also remain at receiver.
        if(flags&(1<<i)) {
            char conflict[16];snprintf(conflict,sizeof(conflict),"x%.12s",id);
            invalid=true;
            printf("VKR CONFLICT " SOURCE " %s\n",id);
            if(nvs_set_blob(store,conflict,&r,sizeof(r))!=ESP_OK || nvs_commit(store)!=ESP_OK) continue;
        }
        if(nvs_erase_key(store,k)!=ESP_OK || nvs_commit(store)!=ESP_OK) {invalid=true; continue;}
        slots[slot]=(index_t){0};
        count[slot>=LAB_ALERTS]--;
        if(!(flags&(1<<i))) {
            last_receipt=lab_now();
            last_route=route;
            printf("VKR ACK " SOURCE " %s %c %lld\n",id,route,last_receipt);
        }
    }
    xSemaphoreGive(mutex);
    return true;
}

// The timer continues to close observation windows while a socket call is blocked.
static void controller(void *arg) {
    path_t path={0};
    int64_t next=lab_now()+500,deadline=0,sample=next+SAMPLE_MS-500;
    unsigned current=0;
    for(;;) {
        int64_t now=lab_now();
        if(deadline && now>=deadline) {
            bool good=answered==current;
            path_observe(&path,good);
            direct_ok=good; reserve=path.backup && !direct_only && (RELAY_ENABLED || LOCAL_ENABLED);
            if(RELAY_ENABLED && path.misses==1 && !direct_only) prepare_link=current;
            printf("VKR PATH " SOURCE " %lld %u %d %u %d\n",now,current,good,path.misses,(int)reserve);
            deadline=0;
        }
        if(now>=next) {
            issued=++current;
            deadline=next+LAB_TIMEOUT;next+=LAB_PERIOD;
        }
        xSemaphoreTake(mutex,portMAX_DELAY);
        static int64_t next_status;
        if(now>=next_status) {
            panel_status();
            next_status=now+2000;
        }
        if(have && now>=sample) {
            if(sample_on) capture(0);
            sample+=SAMPLE_MS;
            if(sample<now) sample=now+SAMPLE_MS;
            nvs_stats_t stats={0};
            nvs_get_stats("cloud",&stats);
            printf("VKR Q " SOURCE " %lld %d %d %lu %u %u %u %u %d\n",now,count[0],count[1],
                   (unsigned long)lost,(unsigned)esp_get_minimum_free_heap_size(),(unsigned)stats.used_entries,
                   (unsigned)stats.free_entries,(unsigned)uxTaskGetStackHighWaterMark(NULL),invalid);
        }
        if(have && synthetic>0 && now>=next_test) {
            capture(4);synthetic--;next_test+=5000;
        }
        xSemaphoreGive(mutex);
        vTaskDelay(pdMS_TO_TICKS(20));
    }
}
static void worker(void *arg) {
    unsigned previous=0,prepared=0;
    bool last_backup=false;
    bool close=true;
    int64_t good_at=-10000;
    for(;;) {
        if(!ready) {vTaskDelay(pdMS_TO_TICKS(100));continue;}
        if(isolated || direct_only || phone_mode || !RELAY_ENABLED) peer_release();
        if(RELAY_ENABLED && prepare_link!=prepared && !isolated && !direct_only) {
            prepared=prepare_link;peer_prepare();
        }
        if(RELAY_ENABLED && !isolated && !direct_only && peer_pending()) peer_serve(lab_now()-good_at<=LAB_PERIOD);
        unsigned round=issued;
        bool backup=reserve && !direct_only;
        bool just_failed=backup && !last_backup;
        last_backup=backup;
        if(previous==round && !just_failed) {vTaskDelay(pdMS_TO_TICKS(20));continue;}
        bool ok=false;
        if(previous!=round) {
            previous=round;
            ok=send_batch('C',backup?'P':'D');
            if(ok) {
                good_at=lab_now();
                answered=round;
                if(!backup) peer_release();
            } else if(RELAY_ENABLED && !isolated && !direct_only) peer_prepare();
        }
        if(backup && !isolated) {
            bool relay=false;
#ifndef SECURITY_CLIMATE_NODE
            if(RELAY_ENABLED) relay=send_batch('B','D');
#endif
            if(!relay && LOCAL_ENABLED) {
                close=true;
                send_batch('L','D');
            }
        } else if(LOCAL_ENABLED && ok && close && !reserve) {
            if(send_batch('L','X')) close=false;
        }
        printf("VKR STACK " SOURCE " %u\n",(unsigned)uxTaskGetStackHighWaterMark(NULL));
    }
}
esp_err_t lab_start(const char *host,bool configured) {
    ready=configured;
    mutex=xSemaphoreCreateMutex();
    if(!mutex) return ESP_ERR_NO_MEM;
#ifdef VKR_PLAIN_TEST
    const char *space="synthetic";
#else
    const char *space="lab2";
#endif
    esp_err_t err=nvs_open_from_partition("cloud",space,NVS_READWRITE,&store);
    if(err!=ESP_OK) return err;
    err=nvs_get_u32(store,"boot",&boot);
    if(err!=ESP_OK && err!=ESP_ERR_NVS_NOT_FOUND) return err;
    if(++boot==0 || nvs_set_u32(store,"boot",boot)!=ESP_OK || nvs_commit(store)!=ESP_OK) return ESP_FAIL;
    nvs_get_u32(store,"lost",&lost);
    for(int i=0;i<LAB_CAP;i++) {
        char k[12];key(i,k);size_t n=0;
        err=nvs_get_blob(store,k,NULL,&n);
        if(err==ESP_ERR_NVS_NOT_FOUND) continue;
        record_t r;
        if(err!=ESP_OK || !fetch(i,&r) || !r.boot || r.kind>4 || r.clock>4 || (i<LAB_ALERTS)!=(r.kind!=0))
            return ESP_ERR_INVALID_STATE;
        slots[i]=(index_t){r.boot,r.seq};count[i>=LAB_ALERTS]++;
    }
    if(!network_init(*host?host:LAB_HOST)) return ESP_FAIL;
    if(xTaskCreate(controller,"lab_timer",4096,NULL,5,NULL)!=pdPASS ||
       xTaskCreate(worker,"lab_tx",8192,NULL,3,NULL)!=pdPASS) return ESP_ERR_NO_MEM;
    enabled=true;
    ESP_LOGI(TAG,"boot=%lu restored=%d/%d",(unsigned long)boot,count[0],count[1]);
    return ESP_OK;
}
