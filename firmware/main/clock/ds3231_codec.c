#include "ds3231_codec.h"

static int decimal(uint8_t bcd)
{
    if ((bcd & 15) > 9 || (bcd >> 4) > 9) return -1;
    return 10 * (bcd >> 4) + (bcd & 15);
}

static uint8_t bcd(int value)
{
    return (uint8_t)((value / 10) << 4 | (value % 10));
}

// Only used for 2000..2099, including the leap year 2000.
static int month_days(int year, int month)
{
    static const int days[] = {31,28,31,30,31,30,31,31,30,31,30,31};
    return days[month - 1] + (month == 2 && year % 4 == 0);
}

bool ds3231_decode(const uint8_t regs[7], int64_t *seconds)
{
    int second = decimal(regs[0]), minute = decimal(regs[1]);
    int hour = decimal(regs[2]);
    if (regs[2] & 0x80) return false;
    if (regs[2] & 0x40) {
        hour = decimal(regs[2] & 0x1f);
        if (hour < 1 || hour > 12) return false;
        hour = hour % 12 + ((regs[2] & 0x20) ? 12 : 0);
    }
    int day = decimal(regs[4]), month = decimal(regs[5]);
    int year = 2000 + decimal(regs[6]);
    if (second < 0 || second > 59 || minute < 0 || minute > 59 || hour < 0 || hour > 23 ||
        regs[3] < 1 || regs[3] > 7 || year < 2024 || month < 1 || month > 12 ||
        day < 1 || day > month_days(year, month)) return false;

    int days = day - 1;
    for (int y = 2024; y < year; y++) days += 365 + (y % 4 == 0);
    for (int m = 1; m < month; m++) days += month_days(year, m);
    *seconds = CLOCK_MIN_SEC + (int64_t)days * 86400 + hour * 3600 + minute * 60 + second;
    return true;
}

bool ds3231_encode(int64_t seconds, uint8_t regs[7])
{
    if (seconds < CLOCK_MIN_SEC || seconds >= CLOCK_END_SEC) return false;
    int days = (int)((seconds - CLOCK_MIN_SEC) / 86400);
    regs[0] = bcd(seconds % 60);
    regs[1] = bcd(seconds / 60 % 60);
    regs[2] = bcd(seconds / 3600 % 24);
    regs[3] = 1 + days % 7; // 2024-01-01 was a Monday.
    int year = 2024, month = 1;
    while (days >= 365 + (year % 4 == 0)) {
        days -= 365 + (year % 4 == 0);
        year++;
    }
    while (days >= month_days(year, month)) {
        days -= month_days(year, month);
        month++;
    }
    regs[4] = bcd(days + 1);
    regs[5] = bcd(month);
    regs[6] = bcd(year - 2000);
    return true;
}
