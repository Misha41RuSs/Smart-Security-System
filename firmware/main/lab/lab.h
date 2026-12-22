#pragma once
#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#include "esp_err.h"
esp_err_t lab_start(const char *host,bool configured);
void lab_configured(void);
void lab_sample(const uint8_t packet[18],uint8_t rising);
void lab_status(uint8_t status[4]);
uint8_t lab_recent_reserve(void);
bool lab_command(const char *text);
int lab_uart_line(uint8_t *data, size_t capacity);
bool lab_wifi_paused(void);
bool lab_relay_active(void);
void peer_ready(uint8_t addr);
void peer_reset(void);
bool peer_link_active(void);
struct ble_gatt_access_ctxt;
int peer_access(uint16_t conn,uint16_t attr,struct ble_gatt_access_ctxt *ctxt,void *arg);
