#include "node_clock.h"
#include "ds3231_codec.h"
#include <stdatomic.h>
#include <stdlib.h>
#include <sys/time.h>
#include "esp_log.h"
#include "esp_sntp.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

#define RTC_ADDRESS 0x68
#define RTC_TIMEOUT_MS 60
#define RTC_CONTROL 0x0e
#define RTC_STATUS 0x0f
#define RTC_OSF 0x80
#define RTC_EOSC 0x80

static const char *TAG = "node_clock";
enum reference { UNKNOWN, RTC, PHONE, SERVER, SNTP };
static const char *const names[] = {"UNKNOWN", "RTC", "PHONE", "SERVER", "SNTP"};
static atomic_int source;
static atomic_bool rtc_ok;
static atomic_bool pending;
static SemaphoreHandle_t sync_lock;
static i2c_master_bus_handle_t bus;
static i2c_master_dev_handle_t rtc;

int64_t node_clock_now_ms(void)
{
    if (atomic_load(&source) == UNKNOWN) return 0;
    struct timeval tv;
    gettimeofday(&tv, NULL);
    if (tv.tv_sec < CLOCK_MIN_SEC || tv.tv_sec >= CLOCK_END_SEC) return 0;
    return (int64_t)tv.tv_sec * 1000 + tv.tv_usec / 1000;
}

const char *node_clock_source(void)
{
    return names[atomic_load(&source)];
}

uint8_t node_clock_flags(void)
{
    // Bit 4 declares support, bits 5..7 report RTC validity and last reference.
    return 0x10 | (atomic_load(&rtc_ok) ? 0x20 : 0) |
           (atomic_load(&source) == RTC ? 0x40 : 0) | (node_clock_now_ms() ? 0x80 : 0);
}

static void set_reference(int64_t ms, enum reference ref)
{
    if (!sync_lock || ms < CLOCK_MIN_SEC * 1000 || ms >= CLOCK_END_SEC * 1000) return;
    xSemaphoreTake(sync_lock, portMAX_DELAY);
    int current = atomic_load(&source);
    if (ref == SNTP || current == UNKNOWN || (ref == SERVER && current != SNTP &&
        (current != SERVER || llabs(node_clock_now_ms() - ms) > 2000))) {
        struct timeval tv = {.tv_sec = ms / 1000, .tv_usec = (ms % 1000) * 1000};
        if (settimeofday(&tv, NULL) == 0) {
            atomic_store(&source, ref);
            atomic_store(&pending, ref != RTC);
            ESP_LOGI(TAG, "UTC from %s: %lld ms", names[ref], (long long)ms);
        }
    }
    xSemaphoreGive(sync_lock);
}

// ESP-IDF's weak hook runs on the TCP/IP task. Keep I2C on the sensor task.
void sntp_sync_time(struct timeval *tv)
{
    set_reference((int64_t)tv->tv_sec * 1000 + tv->tv_usec / 1000, SNTP);
    if (atomic_load(&source) == SNTP) sntp_set_sync_status(SNTP_SYNC_STATUS_COMPLETED);
}

void node_clock_from_phone(int64_t utc_ms)
{
    set_reference(utc_ms, PHONE);
}

void node_clock_from_server(int64_t utc_ms, int64_t roundtrip_ms)
{
    if (roundtrip_ms >= 0 && roundtrip_ms <= 2000 && utc_ms < CLOCK_END_SEC * 1000)
        set_reference(utc_ms + roundtrip_ms / 2, SERVER);
}

static bool read_regs(uint8_t start, uint8_t *data, size_t count)
{
    return i2c_master_transmit_receive(rtc, &start, 1, data, count, RTC_TIMEOUT_MS) == ESP_OK;
}

static bool write_reg(uint8_t address, uint8_t value)
{
    const uint8_t data[] = {address, value};
    return i2c_master_transmit(rtc, data, sizeof(data), RTC_TIMEOUT_MS) == ESP_OK;
}

static bool probe_rtc(void)
{
    if (!bus || i2c_master_probe(bus, RTC_ADDRESS, RTC_TIMEOUT_MS) != ESP_OK) return false;
    if (rtc) return true;
    const i2c_device_config_t cfg = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7,
        .device_address = RTC_ADDRESS,
        .scl_speed_hz = 100000,
    };
    return i2c_master_bus_add_device(bus, &cfg, &rtc) == ESP_OK;
}

static bool read_time(int64_t *seconds)
{
    uint8_t regs[7], flags[2];
    if (!read_regs(0, regs, sizeof(regs)) || !read_regs(RTC_CONTROL, flags, 2)) {
        ESP_LOGW(TAG, "DS3231 register read failed");
        return false;
    }
    // A clock may be ticking even when the calendar has not been set yet.
    static unsigned samples;
    if (samples < 3) {
        ESP_LOGI(TAG, "DS3231 seconds(BCD)=0x%02x OSF=%d EOSC=%d", regs[0],
                 !!(flags[1] & RTC_OSF), !!(flags[0] & RTC_EOSC));
        samples++;
    }
    return !(flags[0] & RTC_EOSC) && !(flags[1] & RTC_OSF) && ds3231_decode(regs, seconds);
}

static bool write_time(int64_t seconds)
{
    uint8_t data[8] = {0}, control, status, verify[7];
    int64_t readback;
    if (!ds3231_encode(seconds, data + 1) || !read_regs(RTC_CONTROL, &control, 1)) return false;
    if ((control & RTC_EOSC) && !write_reg(RTC_CONTROL, control & ~RTC_EOSC)) return false;
    if (i2c_master_transmit(rtc, data, sizeof(data), RTC_TIMEOUT_MS) != ESP_OK ||
        !read_regs(0, verify, sizeof(verify)) || !ds3231_decode(verify, &readback) ||
        readback < seconds || readback > seconds + 1) return false;
    // A1F/A2F are write-zero-to-clear. Preserve both even if an alarm just fired.
    if (!read_regs(RTC_STATUS, &status, 1)) return false;
    if ((status & RTC_OSF) && !write_reg(RTC_STATUS, (status & ~RTC_OSF) | 3)) return false;
    return read_time(&readback) && readback >= seconds && readback <= seconds + 1;
}

void node_clock_service(void)
{
    static int64_t next_check_us;
    bool sync = atomic_exchange(&pending, false);
    int64_t now = esp_timer_get_time();
    if (!sync && now < next_check_us) return;
    next_check_us = now + 30000000;
    static int previous_presence = -1;
    bool present = probe_rtc();
    if (previous_presence != (int)present) {
        previous_presence = present;
        if (present) ESP_LOGI(TAG, "DS3231 detected at 0x68");
        else ESP_LOGW(TAG, "DS3231 no response at 0x68");
    }
    int64_t seconds = 0;
    bool valid = present && read_time(&seconds);
    int current = atomic_load(&source);
    if (valid && current == UNKNOWN) set_reference(seconds * 1000, RTC);
    if (present && current >= PHONE) {
        int64_t utc = node_clock_now_ms() / 1000;
        if (utc && (sync || !valid || llabs(utc - seconds) > 2)) {
            valid = write_time(utc);
            if (valid) ESP_LOGI(TAG, "DS3231 updated and verified");
            else ESP_LOGW(TAG, "DS3231 write/readback failed");
        }
    }
    if (atomic_exchange(&rtc_ok, valid) != valid)
        ESP_LOGI(TAG, "DS3231 %s", valid ? "ready" : "unavailable");
}

void node_clock_start(i2c_master_bus_handle_t sensor_bus)
{
#ifdef VKR_SEPARATE_RTC
    (void)sensor_bus;
    const i2c_master_bus_config_t cfg = {
        .i2c_port = I2C_NUM_1,
#ifdef SECURITY_CLIMATE_NODE
        .sda_io_num = GPIO_NUM_14,
        .scl_io_num = GPIO_NUM_13,
#else
        .sda_io_num = GPIO_NUM_19,
        .scl_io_num = GPIO_NUM_23,
#endif
        .clk_source = I2C_CLK_SRC_DEFAULT,
        .glitch_ignore_cnt = 7,
        .flags.enable_internal_pullup = true,
    };
    ESP_LOGI(TAG, "DS3231 I2C1 SDA=%d SCL=%d", cfg.sda_io_num, cfg.scl_io_num);
    esp_err_t err = i2c_new_master_bus(&cfg, &bus);
    if (err != ESP_OK) {
        bus = NULL;
        ESP_LOGE(TAG, "DS3231 bus init failed: %s", esp_err_to_name(err));
    }
#else
    ESP_LOGI(TAG, "DS3231 shared I2C0 SDA=21 SCL=22");
    bus = sensor_bus;
#endif
    sync_lock = xSemaphoreCreateMutex();
    node_clock_service();
    if (rtc && !atomic_load(&rtc_ok))
        ESP_LOGW(TAG, "DS3231 time invalid or unreadable; waiting for BLE/SNTP/server");
}
