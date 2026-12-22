#pragma once
#include <stdint.h>
#include <stdbool.h>
#include "cJSON.h"

// Immutable from boot until a complete replacement is committed and restarted.
typedef struct {
    char primary[16], backup[16], key[65], pair[33], ca[1536], account_ca[1536];
    uint8_t lab, relay, local, period;
} connection_profile_t;
extern connection_profile_t profile;
bool profile_update(connection_profile_t *next, const cJSON *root, bool account, const char *url);
void profile_status(uint8_t *bytes);
