"""Invoke from an activated ESP-IDF environment. Never erases NVS."""
from pathlib import Path
import argparse, os, sys, subprocess
p=argparse.ArgumentParser()
p.add_argument('role',choices=['A','B'])
p.add_argument('--protocol',choices=['https','mqtts','http','mqtt'],default='https')
p.add_argument('--port',help='If supplied, flash the specified serial device after building')
p.add_argument('--direct',action='store_true',help='Do not use reserve paths')
p.add_argument('--separate-rtc',action='store_true',help='DS3231 on I2C1: A SDA=19 SCL=23, B SDA=14 SCL=13')
args=p.parse_args()
root=Path(__file__).resolve().parent
config=root/'build'/'lab'/args.role
if not all((config/name).is_file() for name in ['ca.pem','lab_config.h']):
    p.error(f'Copy backend/.bench/{args.role} into {config} first')
if 'IDF_PATH' not in os.environ:p.error('Open the ESP-IDF terminal first')
idf=Path(os.environ['IDF_PATH'])/'tools'/'idf.py'
dest=root/'build'/('lab-'+args.role+'-'+args.protocol+('-direct' if args.direct else '')+('-rtc1' if args.separate_rtc else ''))
dest.mkdir(exist_ok=True,parents=True)
settings=dict(SECURITY_CLIMATE_NODE=args.role=='B',SDKCONFIG=(dest/'sdkconfig').as_posix(),
              SDKCONFIG_DEFAULTS='sdkconfig.defaults;sdkconfig.lab',VKR_LAB_DIR=config.as_posix(),
              VKR_BENCH_CA=(config/'ca.pem').as_posix(),VKR_MQTT=args.protocol.startswith('mqtt'),
              VKR_PLAIN_TEST=args.protocol in ['http','mqtt'],VKR_DIRECT_ONLY=args.direct,
              VKR_SEPARATE_RTC=args.separate_rtc)
cmd=[sys.executable,str(idf),'-B',dest.as_posix()]
for key,value in settings.items():
    if isinstance(value,bool):value='ON' if value else 'OFF'
    cmd+=['-D',f'{key}={value}']
if args.port:cmd+=['-p',args.port]
cmd+=['build']
if args.port:cmd+=['flash']
subprocess.run(cmd,cwd=root,check=True)
print('Application bytes:',(dest/'security_system.bin').stat().st_size)
