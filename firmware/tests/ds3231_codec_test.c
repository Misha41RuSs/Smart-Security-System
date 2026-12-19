#include <assert.h>
#include <stdio.h>
#include "../main/clock/ds3231_codec.h"

int main(void)
{
    uint8_t regs[7];
    int64_t actual;
    for (int64_t day = CLOCK_MIN_SEC; day < CLOCK_END_SEC; day += 86400) {
        assert(ds3231_encode(day + 86399, regs));
        assert(ds3231_decode(regs, &actual) && actual == day + 86399);
    }
    assert(!ds3231_encode(CLOCK_MIN_SEC - 1, regs));
    assert(!ds3231_encode(CLOCK_END_SEC, regs));
    uint8_t leap[] = {0, 0, 0x52, 4, 0x29, 0x02, 0x24};
    assert(ds3231_decode(leap, &actual) && actual == 1709164800);
    leap[2] = 0x72;
    assert(ds3231_decode(leap, &actual) && actual == 1709208000);
    leap[6] = 0x25;
    assert(!ds3231_decode(leap, &actual));
    leap[6] = 0x24;
    leap[5] = 0x82;
    assert(!ds3231_decode(leap, &actual));
    leap[5] = 0x02;
    leap[0] = 0x1a;
    assert(!ds3231_decode(leap, &actual));
    puts("DS3231 calendar tests passed");
    return 0;
}
