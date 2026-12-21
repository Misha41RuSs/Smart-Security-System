option(SECURITY_CLIMATE_NODE "Build the ESP32-CL sensor node" OFF)
if(SECURITY_CLIMATE_NODE)
    set(node_source "nodes/climate.c")
else()
    set(node_source "nodes/security.c" "sensors/sonar.c" "sensors/sonar_decode.c")
endif()

set(lab_src "")
if(VKR_LAB_DIR)
    set(lab_src "lab/protocol.c" "lab/wire.c" "lab/peer.c" "lab/network.c" "lab/policy.c")
endif()
idf_component_register(
    SRCS ${node_source} ${lab_src}
         "sensors/climate.c" "clock/node_clock.c" "clock/ds3231_codec.c"
         "transport/security_ble.c" "transport/cloud.c"
    PRIV_REQUIRES mqtt bt nvs_flash esp_hw_support esp_wifi esp_netif esp_event esp_http_client mbedtls json lwip
    REQUIRES driver esp_driver_i2c esp_driver_rmt esp_timer esp_adc
    INCLUDE_DIRS "lab" "clock" "sensors" "transport")

if(SECURITY_CLIMATE_NODE)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE SECURITY_CLIMATE_NODE=1)
endif()

option(VKR_SEPARATE_RTC "Use I2C1 for DS3231 on the two-board stand" OFF)
if(VKR_SEPARATE_RTC)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE VKR_SEPARATE_RTC=1)
endif()

if(VKR_BENCH_CA)
    target_add_binary_data(${COMPONENT_LIB} "${VKR_BENCH_CA}" TEXT RENAME_TO bench_ca)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE VKR_BENCH_TLS=1)
endif()
if(VKR_LAB_DIR)
    if(NOT VKR_BENCH_CA)
        message(FATAL_ERROR "VKR_BENCH_CA is required for lab builds")
    endif()
    target_include_directories(${COMPONENT_LIB} PRIVATE "${VKR_LAB_DIR}")
    target_compile_definitions(${COMPONENT_LIB} PRIVATE VKR_LAB=1)
    if(VKR_MQTT)
        if(NOT CONFIG_MQTT_PROTOCOL_5)
            message(FATAL_ERROR "Enable MQTT 5 in sdkconfig.lab")
        endif()
        target_compile_definitions(${COMPONENT_LIB} PRIVATE VKR_MQTT=1)
    endif()
    if(VKR_DIRECT_ONLY)
        target_compile_definitions(${COMPONENT_LIB} PRIVATE VKR_DIRECT_ONLY=1)
    endif()
    if(VKR_PLAIN_TEST)
        target_compile_definitions(${COMPONENT_LIB} PRIVATE VKR_PLAIN_TEST=1)
    endif()
endif()
