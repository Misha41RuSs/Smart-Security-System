"""UART observer. No RTS reset, only VKR lines in output files."""
import argparse,threading,time
from pathlib import Path

class Capture:
    def __init__(self,folder,node,port):
        import serial
        self.node=node
        self.port=serial.Serial(baudrate=115200,timeout=.25)
        self.port.port=port
        self.port.dtr=False;self.port.rts=False
        self.port.open()
        self.path=folder/(node+'.log')
        self.ready=threading.Event()
        self.stopped=threading.Event()
        self.thread=threading.Thread(target=self.worker,daemon=True)
        self.thread.start()
    def worker(self):
        with self.path.open('a',buffering=1,encoding='utf-8') as f:
            while not self.stopped.is_set():
                raw=self.port.readline().decode(errors='replace').strip()
                if not raw.startswith('VKR '):continue
                parts=raw.split()
                if len(parts)<4 or parts[2]!=self.node:continue
                print(time.time_ns()//1000000,raw,file=f)
                if parts[1]=='PATH' and parts[-1]=='0' and parts[-3]=='1':self.ready.set()
                if parts[1] in ('DROP','CONFLICT','PATH','Q','CONFIG'):print(raw,flush=True)
    def command(self,s):
        if self.node!='A':raise ValueError('Use A for LAB commands')
        self.port.write(('LAB '+s+'\n').encode())
        self.port.flush();time.sleep(.25)
    def close(self):
        self.stopped.set();self.thread.join(1);self.port.close()
if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('folder',type=Path);p.add_argument('node',choices=['A','B']);p.add_argument('port')
    args=p.parse_args();args.folder.mkdir(exist_ok=True,parents=True)
    tap=Capture(args.folder,args.node,args.port)
    try:
        if args.node=='A':
            while True:
                s=input('LAB > ').strip().upper()
                if s=='QUIT':break
                if s:tap.command(s)
        else:
            while True:time.sleep(1)
    except (KeyboardInterrupt,EOFError):pass
    finally:tap.close()
