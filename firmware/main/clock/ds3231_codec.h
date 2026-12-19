#pragma once
#include <stdbool.h>
#include <stdint.h>

// UTC only. The bench accepts calendar years 2024 through 2099.
#define CLOCK_MIN_SEC INT64_C(1704067200)
#define CLOCK_END_SEC INT64_C(4102444800)

bool ds3231_decode(const uint8_t regs[7], int64_t *seconds);
bool ds3231_encode(int64_t seconds, uint8_t regs[7]);
