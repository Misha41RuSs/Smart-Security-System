#include "wire.h"
#include "esp_http_client.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include <string.h>
#include <stdio.h>
#ifdef VKR_UNIFIED
#define ca profile.ca
#else
extern const char ca[] asm("_binary_bench_ca_start");
#endif

typedef struct { char *bytes; size_t n; } response_t;
static esp_err_t read_body(esp_http_client_event_t *ev) {
    response_t *r=ev->user_data;
    if(ev->event_id==HTTP_EVENT_ON_DATA) {
        if(r->n+ev->data_len>=RESP_SIZE) return ESP_FAIL;
        memcpy(r->bytes+r->n,ev->data,ev->data_len);
        r->n+=ev->data_len; r->bytes[r->n]=0;
    }
    return ESP_OK;
}
#ifdef VKR_MQTT
#include "mqtt_client.h"
#include "mqtt5_client.h"
#include <stdatomic.h>
static esp_mqtt_client_handle_t mqtt;
static atomic_bool subscribed;
static QueueHandle_t replies;
static void mqtt_event(void *arg,esp_event_base_t base,int32_t id,void *data) {
    esp_mqtt_event_handle_t e=data;
    switch(id) {
        case MQTT_EVENT_CONNECTED:
            esp_mqtt_client_subscribe(mqtt,"vkr/ack/" SOURCE,1); break;
        case MQTT_EVENT_SUBSCRIBED: subscribed=true; break;
        case MQTT_EVENT_DISCONNECTED: subscribed=false; break;
        case MQTT_EVENT_PUBLISHED:
            printf("VKR PUBACK " SOURCE " %d %lld\n",e->msg_id,lab_now());break;
        case MQTT_EVENT_DATA:
            if(e->data_len>0 && e->data_len<RESP_SIZE && e->data_len==e->total_data_len &&
               e->topic_len==strlen("vkr/ack/" SOURCE) && !memcmp(e->topic,"vkr/ack/" SOURCE,e->topic_len)) {
                char data_buf[RESP_SIZE]={0};
                memcpy(data_buf,e->data,e->data_len);
                xQueueSend(replies,data_buf,0);
            }
            break;
        default: break;
    }
}
static bool publish(const char *msg,char *reply,int timeout) {
    if(!subscribed) return false;
    const char *tag=strrchr(msg,'|');
    if(!tag) return false;
    if(!strncmp(msg,"B|",2)) tag-=65;
    int64_t until=lab_now()+timeout;
    int mid=esp_mqtt_client_enqueue(mqtt,"vkr/in/" SOURCE,msg,0,1,0,true);
    if(mid<0) return false;
    printf("VKR PUBLISH " SOURCE " %d %lld %u\n",mid,lab_now(),(unsigned)strlen(msg));
    for(;;) {
        int64_t left=until-lab_now();
        if(left<=0 || xQueueReceive(replies,reply,pdMS_TO_TICKS(left))!=pdTRUE) return false;
        if(strlen(reply)>66 && !memcmp(reply+2,tag+1,64)) return true;
    }
}
#endif
static char endpoint[2][64];
bool network_init(const char *host) {
#ifdef VKR_PLAIN_TEST
    const char *scheme="http"; int port=8080;
#else
    const char *scheme="https"; int port=8443;
#endif
    const char *local=host;
#ifdef VKR_UNIFIED
    local=profile.backup;
#endif
    for(int i=0;i<2;i++)
        snprintf(endpoint[i],sizeof(endpoint[i]),"%s://%s:%d/lab/frame",scheme,i?local:host,port+i);
#ifdef VKR_MQTT
    esp_mqtt_client_config_t cfg={
#ifdef VKR_PLAIN_TEST
        .broker.address.hostname=host,.broker.address.port=1883,.broker.address.transport=MQTT_TRANSPORT_OVER_TCP,
#else
        .broker.address.hostname=host,.broker.address.port=8883,.broker.address.transport=MQTT_TRANSPORT_OVER_SSL,
        .broker.verification.certificate=ca,
#endif
        .session.protocol_ver=MQTT_PROTOCOL_V_5,
        .session.disable_clean_session=true,
        .session.keepalive=15,
        .credentials.client_id="vkr-" SOURCE,
        .credentials.username=SOURCE,
        .credentials.authentication.password=LAB_BROKER_PASSWORD,
        .buffer.size=2048,.buffer.out_size=2048,.outbox.limit=8192,
        .network.reconnect_timeout_ms=2000,.network.timeout_ms=2000
    };
    esp_mqtt5_connection_property_config_t props={.session_expiry_interval=900};
    replies=xQueueCreate(4,RESP_SIZE);
    mqtt=esp_mqtt_client_init(&cfg);
    return mqtt && replies && esp_mqtt5_client_set_connect_property(mqtt,&props)==ESP_OK &&
        esp_mqtt_client_register_event(mqtt,ESP_EVENT_ANY_ID,mqtt_event,NULL)==ESP_OK &&
        esp_mqtt_client_start(mqtt)==ESP_OK;
#else
    return true;
#endif
}
bool request(char target,const char *frame,char *response,int timeout) {
    response[0]=0;
#ifdef VKR_MQTT
    if(target=='C') return publish(frame,response,timeout);
#endif
    response_t data={.bytes=response};
    esp_http_client_config_t cfg={
        .url=endpoint[target=='L'],
#ifndef VKR_PLAIN_TEST
        .cert_pem=ca,
#endif
        .event_handler=read_body,.user_data=&data,.timeout_ms=timeout,
        .method=HTTP_METHOD_POST,.disable_auto_redirect=true,.buffer_size=512,.buffer_size_tx=512
    };
    esp_http_client_handle_t h=esp_http_client_init(&cfg);
    if(!h) return false;
    esp_http_client_set_header(h,"Content-Type","text/plain");
    esp_http_client_set_post_field(h,frame,strlen(frame));
    bool ok=esp_http_client_perform(h)==ESP_OK && esp_http_client_get_status_code(h)==200 && data.n>0;
    esp_http_client_cleanup(h);
    return ok;
}
