"""Allowlisted lab operations. Credentials and the USB protocol stay on loopback."""
import ipaddress
import json
import re
import secrets
import ssl
import struct
import threading
import time
import urllib.request
from urllib.parse import urlencode

USB = frozenset(("WIFI_ON","WIFI_OFF","BLE_ON","BLE_OFF","RESTART","TEST","QUEUE","RESTORE"))
FAULTS = {"BLOCK":"all", "ALLOW":"none", "BLOCK_A":"A", "BLOCK_B":"B", "HOLD":"upload"}
ERRORS = {
    "BUSY":"Дождитесь показаний, снимите охрану и выключите сирену.",
    "FULL":"Очередь тревог заполнена.",
    "STORAGE":"Ошибка памяти NVS.",
    "PROFILE":"Разрешите ретрансляцию в профиле на телефоне.",
}


class Refused(Exception):
    pass


def item(raw):
    eid,boot,uptime,utc,clock,kind,packet=raw.split(".")
    if (not re.fullmatch("[0-9a-f]{32}",eid) or kind not in ("SAMPLE","TEST","LIGHT","DISTANCE","OVERHEAT")
            or clock not in ("UNKNOWN","RTC","PHONE","SERVER","SNTP")
            or not re.fullmatch("01[0-9a-f]{34}",packet)):
        raise ValueError()
    distance,light,temp,humidity,pressure=struct.unpack_from("<HHhHH",bytes.fromhex(packet),2)
    return dict(id=eid,boot=int(boot),up=int(uptime),utc=int(utc),clock=clock,kind=kind,
                temp=None if temp==-32768 else temp/10, humidity=None if humidity==65535 else humidity/10,
                pressure=None if pressure==65535 else pressure/10,light=None if light==65535 else light,
                distance=None if distance==65535 else distance/10)


class Console:
    def __init__(self):
        self.channel=None
        self.pending=None
        self.seen=0
        self.flags={}

    def ingest(self,op,x,now):
        if op=="PANEL" and len(x)==9 and x[0]=="1":
            wifi_cut,permit,relay,isolated,direct,a,m,lost=map(int,x[1:])
            self.flags=dict(wifiCut=bool(wifi_cut),permit=bool(permit),relay=bool(relay),
                            isolated=bool(isolated),direct=bool(direct),alerts=a,samples=m,
                            queue=a+m,lost=lost)
            self.seen=now
        elif self.pending and len(x)>=2 and x[0]==self.pending["id"]:
            p=self.pending
            if op=="ROW" and len(p["items"])<12:
                p["items"].append(item(x[1]))
            elif op=="PAGE" and len(x)==3:
                p.update(next=int(x[1]),size=int(x[2]))
            elif op=="DONE":
                p["code"]=x[1]
                p["event"].set()

    def available(self,now):
        return bool(self.channel and self.seen and now-self.seen<6)

    def send(self,board,action,offset,lock):
        if action not in USB or (action=="TEST" and board.role!="A") or offset>=192:
            raise ValueError()
        with lock:
            now=time.monotonic()
            if not self.available(now) or not board.snapshot(now)["online"]:
                raise Refused("Нет актуального статуса лабораторной прошивки.")
            if self.pending:
                raise Refused("Плата уже выполняет команду.")
            p=dict(id=secrets.token_hex(4),event=threading.Event(),items=[])
            self.pending=p
            channel=self.channel
        try:
            frame=f"LAB UI {board.role} {p['id']} {action} {offset}\n".encode()
            if channel.write(frame)!=len(frame) or not p["event"].wait(3):
                raise Refused("Нет квитанции USB. Проверьте состояние платы перед повтором.")
            if p["code"]!="OK":
                raise Refused(ERRORS.get(p["code"],"Плата отклонила команду."))
            if action=="QUEUE":
                if p.get("size")!=len(p["items"]):
                    raise Refused("Неполный ответ UART. Обновите список.")
                return dict(rows=[dict(**v,src=board.role,state="NVS") for v in p["items"]],next=p["next"])
            return dict(ok=True)
        finally:
            with lock:
                self.pending=None


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):
        return None


def endpoint(config,role,path,params=None):
    cfg=json.loads((config/"lab.json").read_text())
    ip=str(ipaddress.IPv4Address(cfg["host"]))
    port={"C":8443,"L":8444}[role]
    ctx=ssl.create_default_context(cafile=str(config/"ca.pem"))
    url=f"https://{ip}:{port}/lab/{path}"
    if params:
        url+="?"+urlencode(params)
    req=urllib.request.Request(url,headers={"X-Lab":cfg["admin"]},data=b"" if path=="fault" else None)
    client=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect(),
                                       urllib.request.HTTPSHandler(context=ctx))
    with client.open(req,timeout=2) as res:
        return json.load(res)


def status(data,role):
    if data["role"]!=role or data["mode"] not in FAULTS.values():
        raise ValueError()
    return dict(ok=True,count=int(data["count"]),backlog=int(data["backlog"]),
                drop=int(data.get("drop",0)),conflicts=int(data.get("conflicts",0)),
                standby=bool(data["standby"]),mode=data["mode"])


def server_command(config,role,action,offset):
    if not config:
        raise Refused("Запустите монитор с --bench и каталогом .bench.")
    if action=="QUEUE":
        jobs=endpoint(config,role,"inspect",{"offset":offset})
        rows=[]
        for i,j in enumerate(jobs[:12]):
            for raw in j["items"]:
                rows.append(dict(**item(raw),src=j["source"],state=j["state"],at=int(j["at"]),
                                 batch=offset+i+1,attempts=int(j["attempts"])))
        return dict(rows=rows,next=offset+12 if len(jobs)>12 else -1)
    if action=="LOSE":
        current=status(endpoint(config,role,"status"),role)
        if current["mode"]!="none" or current["drop"]:
            raise Refused("Сначала восстановите штатный приём.")
        params={"mode":"none","lost":1}
    elif action in FAULTS and not (role=="L" and action in ("BLOCK_A","BLOCK_B")):
        params={"mode":FAULTS[action]}
    else:
        raise ValueError()
    return status(endpoint(config,role,"fault",params),role)


def detect():
    """Identify roles by telemetry, without toggling reset lines or writing commands."""
    import serial
    from serial.tools import list_ports
    found={}
    for port in list_ports.comports():
        if not (port.vid==0x1a86 or port.device.startswith("/dev/cu.usbserial")):
            continue
        try:
            s=serial.Serial(baudrate=115200,timeout=.25)
            s.port=port.device
            s.dtr=s.rts=False
            with s:
                until=time.monotonic()+5
                while time.monotonic()<until:
                    match=re.search(rb"IOT STATUS ESP32-(SS|CL) ",s.read_until(size=1024))
                    if match:
                        role="A" if match[1]==b"SS" else "B"
                        if role in found:
                            raise Refused("Повтор роли "+role+". Задайте --a и --b явно.")
                        found[role]=s.port
                        break
        except (OSError,serial.SerialException):
            continue
    if len(found)!=2:
        raise Refused("Нужны две ESP32 с IOT STATUS. Закройте Serial Monitor или укажите --a и --b.")
    return found["A"],found["B"]
