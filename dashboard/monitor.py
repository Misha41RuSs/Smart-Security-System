"""Loopback monitor with optional explicit laboratory controls."""
import argparse
import collections
import http.server
import json
import mimetypes
import re
import urllib.error
import bench_control as control
import threading
import time
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
FILES = ("index.html", "style.css", "model.js", "icons.js", "panel.js", "app.js")
ANSI = re.compile(r"\x1b\[[\d;]*m")
A_LINE = re.compile(r"\[\s*(ЖДУЩ|ОХРАНА)\s*\]\s*Дист:\s*([-\d.]+)\s*см\s*\|\s*Свет:\s*(-?\d+)\s*\|\s*Темп:\s*([-\d.]+)\s*C\s*\|\s*Влаж:\s*([-\d.]+)\s*%\s*\|\s*Давл:\s*([-\d.]+)")
B_LINE = re.compile(r"valid T/H/P=(\d)/(\d)/(\d)\s+T=([-\d.]+) C H=([-\d.]+) % P=([-\d.]+)")
LOCK = threading.RLock()
EVENTS = collections.deque(maxlen=150)
LAST = 0
SERVERS = {}


def log(src, text, kind="ok"):
    EVENTS.appendleft(dict(t=time.time(), src=src, text=text, kind=kind))


def reading(value):
    return None if value == "--" else float(value)


class Board:
    def __init__(self, role, port):
        self.role, self.port = role, port
        self.count = self.last = self.notice = 0
        self.status = "Ожидание"
        self.values = {}
        self.extra = {}
        self.recent = collections.deque(maxlen=1200)
        self.stale = False
        self.console = control.Console()

    def state(self, label, kind="warn"):
        if self.status != label:
            self.status = label
            log(self.role, label, kind)

    def update(self, key, value, note=None):
        if self.extra.get(key) != value:
            self.extra[key] = value
            if note:
                log(self.role, note)

    def ingest(self, raw):
        line = ANSI.sub("", raw).strip()
        now = time.monotonic()
        a, b = A_LINE.search(line), B_LINE.search(line)
        if a or b:
            if (self.role == "A") != bool(a):
                self.status = "Проверьте порт"
                self.last = 0
                return
            if a:
                mode, distance, light, t, h, p = a.groups()
                vals = dict(temp=reading(t), hum=reading(h), pressure=reading(p),
                            distance=reading(distance), light=int(light), armed=mode=="ОХРАНА")
            else:
                g = b.groups()
                vals = {k: reading(g[i+3]) if g[i]=="1" else None
                        for i,k in enumerate(("temp","hum","pressure"))}
            if self.stale or self.status != "Приём":
                self.state("Приём", "ok")
                self.stale = False
            if a and self.values.get("armed") != vals["armed"]:
                log("A", "Охрана включена" if vals["armed"] else "Режим ожидания", "warn" if vals["armed"] else "ok")
            self.last, self.values = now, vals
            self.count += 1
            self.recent.append(now)
            if now - self.notice >= 5:
                self.notice = now
                log(self.role, "Снимок датчиков" + (f" · {vals['temp']:.1f} °C" if vals["temp"] is not None else ""), "data")
            return
        status = re.fullmatch(r"IOT STATUS ESP32-(SS|CL) (\d{1,3}) (\d{1,3}) ([01]) (UNKNOWN|PHONE|RTC|SERVER|SNTP)",line)
        if status:
            if (self.role=="A")!=(status[1]=="SS"):
                return
            flags, sensors = int(status[2]), int(status[3])
            self.update("wifi",bool(flags & 2),"Wi-Fi · "+("есть IP" if flags & 2 else "нет IP"))
            self.update("ble",status[4]=="1","BLE · "+("есть соединение" if status[4]=="1" else "нет соединения"))
            if self.role=="A":
                self.update("siren",bool(sensors & 2),"Сирена · "+("включена" if sensors & 2 else "выключена"))
            if flags & 16:
                self.update("rtc","Готовы" if flags & 32 else "Нет проверки")
            self.extra["clock"]=status[5] if status[5]!="UNKNOWN" else None
            self.extra["statusAt"]=now
            return
        if "rst:0x" in line:
            self.console.seen=0
            self.extra.clear()
            self.last = 0
            self.state("Перезапуск")
        elif "DS3231 ready" in line or "DS3231 updated and verified" in line:
            self.update("rtc", "Готовы", "DS3231 · время проверено")
        elif "DS3231 no response" in line or "DS3231 unavailable" in line:
            self.update("rtc", "Нет ответа", "DS3231 · нет ответа")
        elif "DS3231 time invalid" in line:
            self.update("rtc", "Не заданы", "DS3231 · время не задано")
        elif "UTC from " in line:
            match = re.search(r"UTC from (RTC|PHONE|SERVER|SNTP):", line)
            if match:
                self.update("clock", match[1], "Источник времени · "+match[1])
        elif "sta ip:" in line or "wifi:connected with" in line:
            self.update("wifi", True, "Wi-Fi подключён")
        elif "wifi:state: run -> init" in line or "wifi:disconnected" in line:
            self.update("wifi", False, "Wi-Fi отключён")
        elif "VKR " in line:
            fields = line[line.index("VKR "):].split()
            if len(fields) < 4 or fields[2] != self.role:
                return
            op, x = fields[1], fields[3:]
            self.console.ingest(op,x,now)
            if op == "Q" and len(x) >= 4:
                self.extra.update(queue=int(x[1])+int(x[2]), lost=int(x[3]))
            elif op == "PATH" and len(x) >= 5:
                path = "Резерв" if x[4]=="1" else ("Прямой" if x[2]=="1" else "Проверка")
                self.update("path", path, "Канал · "+path)
            elif op == "ACK" and len(x) >= 3 and x[1] in ("B","C","L"):
                self.extra.update(route=x[1], ackAt=now, ack=self.extra.get("ack",0)+1)
                log(self.role, "Квитанция · "+{"C":"облако","B":"через BLE","L":"локальный сервер"}[x[1]],"data")
            elif op in ("DROP","CONFLICT"):
                log(self.role, "Потеря записи" if op=="DROP" else "Конфликт записи", "error")

    def snapshot(self, now):
        age = now - self.last if self.last else None
        online = bool(self.last) and age < (3 if self.role=="A" else 7) and self.status=="Приём"
        if not online and self.status=="Приём" and not self.stale:
            self.stale = True
            self.extra.clear()
            log(self.role, "Нет новых показаний", "warn")
        meta = dict(self.extra) if online else {}
        if now-meta.pop("statusAt", now)>8:
            for field in ("wifi","ble","siren","clock","rtc"):
                meta.pop(field,None)
        if now-meta.pop("ackAt",-100) > 8:
            meta.pop("route",None)
        if online and self.console.available(now):
            meta.update(self.console.flags,panel=True)
        return dict(id=self.role, port=self.port, online=online, count=self.count, age=age,
                    state=self.status if not self.stale or self.status!="Приём" else "Нет данных",
                    values=self.values if online else {}, meta=meta,
                    rate=sum(now-t<5 for t in self.recent)/5,
                    history=[int(t) for t in self.recent if now-t<61])

    def watch(self, adapter):
        try:
            import serial
            from serial.tools import list_ports
        except ImportError:
            with LOCK:
                self.state("Нужен pyserial")
            return
        while True:
            if time.monotonic()-LAST > 4:
                time.sleep(.4)
                continue
            try:
                if adapter:
                    ports = list_ports.comports()
                    if not any(d.device==self.port and (d.vid,d.pid)==(0x1a86,0x7523) for d in ports):
                        raise OSError("CH340 absent")
                channel = serial.Serial(baudrate=115200,timeout=.3,write_timeout=.5)
                channel.port = self.port
                channel.dtr = channel.rts = False
                channel.open()
                with channel:
                    with LOCK:
                        self.console.channel=channel
                        self.console.seen=0
                        self.state("Чтение "+self.port,"data")
                        self.last = 0
                        self.extra.clear()
                    while time.monotonic()-LAST < 4:
                        line = channel.read_until(size=1024).decode("utf-8","replace")
                        with LOCK:
                            try:
                                self.ingest(line)
                            except (IndexError, ValueError):
                                pass
                    with LOCK:
                        self.state("Порт свободен","data")
            except (OSError,serial.SerialException):
                with LOCK:
                    self.state("Порт занят или отключён")
                    self.last = 0
                time.sleep(2)
            finally:
                with LOCK:
                    self.console.channel=None


def receivers(config):
    while True:
        if time.monotonic()-LAST < 4:
            for role in ("C","L"):
                try:
                    state=control.status(control.endpoint(config,role,"status"),role)
                except (OSError,ValueError,TypeError,KeyError):
                    state=dict(ok=False)
                with LOCK:
                    SERVERS[role]=(time.monotonic(),state)
        time.sleep(2)


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self,*args):
        pass

    def reply(self,code,content):
        body=json.dumps(content,allow_nan=False).encode()
        self.send_response(code)
        self.send_header("Content-Type","application/json; charset=utf-8")
        self.send_header("Cache-Control","no-store")
        self.send_header("Content-Length",str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        host=self.headers.get("Host","")
        if (self.path!="/api/control" or not self.server.control
                or host not in (f"127.0.0.1:{self.server.server_port}",f"localhost:{self.server.server_port}")
                or self.headers.get("Origin")!="http://"+host
                or self.headers.get("Sec-Fetch-Site","same-origin")!="same-origin"
                or self.headers.get("X-Stand")!="control" or self.headers.get_content_type()!="application/json"):
            return self.send_error(403)
        try:
            self.connection.settimeout(4)
            size=int(self.headers.get("Content-Length","0"))
            if not 0<size<=256: raise ValueError()
            cmd=json.loads(self.rfile.read(size))
            if not isinstance(cmd,dict) or set(cmd)!={"target","action","offset"}: raise ValueError()
            role,action,offset=cmd["target"],cmd["action"],cmd["offset"]
            if (role not in ("A","B","C","L") or type(action)!=str or type(offset)!=int
                    or not 0<=offset<=2147483600 or (action!="QUEUE" and offset)): raise ValueError()
            if role in ("A","B"):
                board=self.server.boards[0 if role=="A" else 1]
                result=board.console.send(board,action,offset,LOCK)
            else:
                with self.server.command_lock:
                    result=control.server_command(self.server.bench,role,action,offset)
                    if action!="QUEUE":
                        with LOCK:
                            SERVERS[role]=(time.monotonic(),result)
            if action!="QUEUE":
                with LOCK:
                    log(role,"Подтверждена команда · "+action,"data")
            return self.reply(200,result)
        except control.Refused as err:
            return self.reply(409,{"error":str(err)})
        except urllib.error.HTTPError as err:
            msg="Обновите сервер через sh lab.sh up." if err.code==404 else "Сервер отклонил запрос. Проверьте профиль и версию стенда."
            return self.reply(502,{"error":msg})
        except (ValueError,TypeError,KeyError,IndexError):
            return self.reply(400,{"error":"Недопустимая команда или некорректный ответ."})
        except OSError:
            return self.reply(502,{"error":"Нет ответа. Проверьте USB, сервер и каталог .bench."})

    def do_GET(self):
        global LAST
        host=self.headers.get("Host","")
        if host not in (f"127.0.0.1:{self.server.server_port}",f"localhost:{self.server.server_port}") or self.headers.get("Sec-Fetch-Site")=="cross-site":
            return self.send_error(403)
        target=self.path.split('?')[0][1:] or "index.html"
        if target=="api/state":
            if self.headers.get("X-Stand")!="view":
                return self.send_error(403)
            with LOCK:
                LAST=now=time.monotonic()
                nodes=[b.snapshot(now) for b in self.server.boards]
                history=collections.Counter(t for n in nodes for t in n.pop("history"))
                data=dict(now=time.time(),nodes=nodes,events=list(EVENTS),control=self.server.control,
                          bench=bool(self.server.bench),
                          servers={k:v for k,(stamp,v) in SERVERS.items() if now-stamp<8},
                          traffic=[history.get(t,0) for t in range(int(now)-60,int(now))])
                body=json.dumps(data,allow_nan=False).encode()
            mime="application/json"
        elif target in FILES:
            body=(ROOT/target).read_bytes()
            mime="text/javascript" if target.endswith(".js") else mimetypes.guess_type(target)[0]
        else:
            return self.send_error(404)
        self.send_response(200)
        self.send_header("Content-Type",mime+"; charset=utf-8")
        self.send_header("Content-Length",str(len(body)))
        self.send_header("Cache-Control","no-store")
        self.send_header("X-Content-Type-Options","nosniff")
        self.send_header("Content-Security-Policy","default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; img-src 'self' data:")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError,ConnectionResetError):
            pass


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--a",default="COM3")
    parser.add_argument("--b",default="COM4")
    parser.add_argument("--port",type=int,default=8765)
    parser.add_argument("--bench",type=Path,help="private backend/.bench directory")
    parser.add_argument("--control",action="store_true",help="allow local lab commands in real mode")
    parser.add_argument("--auto",action="store_true",help="identify USB ports by ESP32 status lines")
    parser.add_argument("--open",action="store_true")
    args=parser.parse_args()
    if args.auto:
        try:
            args.a,args.b=control.detect()
            print(f"A: {args.a}   B: {args.b}")
        except (ImportError,control.Refused) as err:
            parser.error(str(err))
    if args.a==args.b:
        parser.error("Use different serial ports")
    with http.server.ThreadingHTTPServer(("127.0.0.1",args.port),Handler) as server:
        server.bench=args.bench
        server.control=args.control
        server.command_lock=threading.Lock()
        server.boards=[Board("A",args.a),Board("B",args.b)]
        for board in server.boards:
            threading.Thread(target=board.watch,args=(board.port in ("COM3","COM4"),),daemon=True).start()
        if args.bench:
            threading.Thread(target=receivers,args=(args.bench,),daemon=True).start()
        url=f"http://127.0.0.1:{server.server_port}/"
        print(url, "  Ctrl+C to stop",flush=True)
        if args.open:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__=="__main__":
    main()
