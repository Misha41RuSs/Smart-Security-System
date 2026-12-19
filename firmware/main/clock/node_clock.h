#pragma once
#include "driver/i2c_master.h"

void node_clock_start(i2c_master_bus_handle_t bus);
void node_clock_service(void);
void node_clock_from_phone(int64_t utc_ms);
void node_clock_from_server(int64_t utc_ms, int64_t roundtrip_ms);
int64_t node_clock_now_ms(void);
const char *node_clock_source(void);
uint8_t node_clock_flags(void);
