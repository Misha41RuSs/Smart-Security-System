#pragma once

#include <stdbool.h>
#include "esp_err.h"
#include "driver/i2c_master.h"

i2c_master_bus_handle_t sensor_bus_start(void);

typedef struct {
    bool temp_valid;
    bool hum_valid;
    bool press_valid;
    float temp_c;
    float hum_pct;
    float press_hpa;
} climate_data_t;

// The callback runs in the climate task after each sample, including failures.
esp_err_t climate_start(i2c_master_bus_handle_t bus, void (*callback)(const climate_data_t *));
