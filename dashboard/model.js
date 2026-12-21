// Discrete model. A step is one simulated second. No hardware/network dependencies.
class Simulation {
  constructor(count=2,{rate=8,directOnly=false,observe=null,quiet=false}={}) {
    this.setRate(rate);
    this.directOnly=directOnly;this.observe=observe;this.quiet=quiet;
    this.time=0; this.cloud=true; this.local=true; this.nodes=[];
    this.events=[]; this.spool=[]; this.history=[]; this.flows=[];
    this.stats={created:0,cloud:0,ble:0,local:0,lost:0,alarm:0,late:0,retired:0};
    this.resize(count);
    this.event('Сеть','Модель запущена');
    this.tick();
  }
  setRate(rate) {
    if(!Number.isInteger(rate)||rate<1||rate>4096)throw Error('Недопустимый лимит выгрузки');
    this.rate=rate;
  }
  event(src,text,kind='ok') {
    if(this.quiet)return;
    this.events.unshift({t:this.time,src,text,kind});
    this.events.length=Math.min(250,this.events.length);
  }
  resize(count) {
    if(!Number.isInteger(count)||count<2||count>1024||count%2) throw Error('2–1024, целое число пар');
    if(count<this.nodes.length) {
      for(const node of this.nodes.slice(count)) this.stats.retired+=node.q.length;
      this.nodes.length=count;
    }
    while(this.nodes.length<count) {
      const i=this.nodes.length, guard=i%2===0;
      const id=(guard?'A':'B')+(i<2?'':1+Math.floor(i/2));
      this.nodes.push({id,i,guard,power:true,wifi:true,ble:true,miss:0,hit:0,reserve:false,
        q:[],sent:0,loss:0,route:'',since:this.time,boot:this.time-(i<2?0:i%5),probe:null});
    }
    this.event('Сеть','Узлов в сети · '+count,'data');
  }
  peer(n) { return this.nodes[n.i^1]; }
  route(n) {
    if(!n.power) return 'off';
    if(this.directOnly||!n.reserve) return n.wifi&&this.cloud?'C':'wait';
    const p=this.peer(n);
    if(n.guard&&n.ble&&p.power&&p.ble&&p.wifi&&this.cloud&&!p.reserve) return 'B';
    if(n.wifi&&this.local) return 'L';
    return 'queue';
  }
  setGroup(start,end,key,enabled,guardsOnly=false){
    if(!['power','wifi','ble'].includes(key)||start<0||end>this.nodes.length||end<=start)throw Error('Группа вне сети');
    for(let i=start;i<end;i++){
      const n=this.nodes[i];
      if((guardsOnly&&!n.guard)||n[key]===enabled)continue;
      this.switchNode(n,key,enabled);
    }
    this.reroute();
    this.event('Сеть',this.nodes[start].id+'–'+this.nodes[end-1].id+' · '+({power:'питание',wifi:'Wi-Fi',ble:'BLE'})[key]+(guardsOnly?' у A':'')+(enabled?' вкл.':' выкл.'),enabled?'ok':'warn');
  }
  switchNode(n,k,value){
    n[k]=value;
    if(k==='power'){
      n.miss=n.hit=0;n.reserve=false;n.probe=null;
      n.boot=this.time;
    }
  }
  toggle(i,k) {
    const n=this.nodes[i];
    if(!['power','wifi','ble'].includes(k))return;
    this.switchNode(n,k,!n[k]);
    this.event(n.id,({power:'Питание',wifi:'Wi-Fi',ble:'Bluetooth'})[k]+(n[k]?' · включено':' · отключено'),n[k]?'ok':'warn');
    this.reroute();
  }
  server(k) {
    if(k!=='cloud'&&k!=='local')return;
    this[k]=!this[k];
    this.event(k==='cloud'?'C':'L',this[k]?'Сервер восстановлен':'Сервер отключён',this[k]?'ok':'error');
    this.reroute();
  }
  reroute() {
    for(const n of this.nodes){
      const path=this.route(n);
      if(n.route&&path!==n.route){
        this.event(n.id,({C:'Прямой маршрут восстановлен',B:'Обход через '+this.peer(n).id+' по BLE',
          L:'Приём на локальном сервере',queue:'Записи остаются на ESP32',wait:'Нет прямого пути · проверка',off:'Узел обесточен'})[path],
          ['wait','queue','off'].includes(path)?'warn':'ok');
        n.since=this.time;
      }
      n.route=path;
    }
  }
  generate(n,alarm=false) {
    if(!n.power)return;
    const s=this.stats;
    s.created++;
    const item={id:s.created,src:n.id,t:this.time,alarm};
    if(this.observe)this.observe('created',item,this.time);
    if(alarm) {s.alarm++; this.event(n.id,'Сформирована тревога','warn');}
    if(n.q.filter(m=>m.alarm===alarm).length >= (alarm?64:128)){
      if(this.observe)this.observe('lost',item,this.time);
      s.lost++;n.loss++;this.event(n.id,'Очередь заполнена · потеря','error');return;
    }
    n.q.push(item);
  }
  tick(alarmPeriod=0){
    this.time++;
    const t=this.time, s=this.stats;
    this.flows=[];
    // Probe every 3 s. A probe takes up to 2 s. Two consecutive misses / successes switch paths.
    for(const n of this.nodes) {
      if(!n.power)continue;
      if((t-n.boot-1)%5===0)this.generate(n);
      if(alarmPeriod&&n.guard&&(t-n.boot-1)%alarmPeriod===0)this.generate(n,true);
      const direct=n.wifi&&this.cloud;
      if((t-n.boot-1)%3===0)n.probe={due:t+2,ok:direct};
      if(n.probe){
        n.probe.ok=n.probe.ok&&direct;
        if(t===n.probe.due){
          n.hit=n.probe.ok?n.hit+1:0;
          n.miss=n.probe.ok?0:n.miss+1;
          n.probe=null;
          if(n.miss>=2)n.reserve=true;
          if(n.hit>=2)n.reserve=false;
        }
      }
    }
    this.reroute();
    let direct=0,via=0,local=0;
    for(const n of this.nodes) {
      const path=n.route;
      if(!['C','B','L'].includes(path)||!n.q.length) continue;
      if((t-n.boot-1)%3!==0 && n.since!==t) continue;
      // The first still timely alarm has precedence, then FIFO across classes.
      let k=n.q.findIndex(x=>x.alarm&&t-x.t<=15);
      const items=(k>=0?n.q.splice(k,1):[]).concat(n.q.splice(0,k<0?8:7));
      const size=items.length;
      for(const m of items)if(m.alarm){
        if(t-m.t>15)s.late++;
        this.event(n.id,'Тревога №'+m.id+' · '+(path==='L'?'L':'C')+' за '+(t-m.t)+' с',t-m.t>15?'warn':'ok');
      }
      if(this.observe)for(const m of items)this.observe(path,m,t);
      n.sent+=size;
      this.flows.push({src:n.id,to:path,count:size});
      if(path==='L'){this.spool.push(...items);s.local+=size;local+=size;}
      else {s.cloud+=size;if(path==='B'){s.ble+=size;via+=size;}else direct+=size;}
    }
    if(this.local&&this.cloud&&this.spool.length){
      const uploaded=this.spool.splice(0,this.rate),size=uploaded.length;
      if(this.observe)for(const m of uploaded)this.observe('upload',m,t);
      s.cloud+=size;
      this.flows.push({src:'L',to:'C',count:size});
      this.event('L','В облако выгружено '+size+' · осталось '+this.spool.length,'data');
    }
    if(direct)this.event('Сеть','Напрямую в C · '+direct,'data');
    if(via)this.event('BLE','Через соседний узел в C · '+via,'data');
    if(local)this.event('L','Сохранено локально · '+local,'data');
    this.history.push([direct,via,local]);
    if(this.history.length>60)this.history.shift();
  }
  get backlog(){return this.nodes.reduce((a,n)=>a+n.q.length,0)+this.spool.length}
  get standby(){return this.local&&!this.spool.length&&!this.nodes.some(n=>n.route==='L')}
}



// Controlled trials track just the cohort created while the fault is active.
// Continuing arrivals after recovery still compete for the same queues.
const TRIAL_SIZES=[2,4,8,16,32,64,128,256,512,1024];
const faults={cloud:'Отказ облака C',wifi:'Нет Wi-Fi у всех A',isolation:'Недоступны C и L',normal:'Штатная связь'};
function trial(count,config,directOnly=false){
  const {fault,rate,duration}=config, warm=60,window=120,restore=warm+duration;
  if(!Object.hasOwn(faults,fault)||!Number.isInteger(duration)||duration<1||duration>1800)
    throw Error('Некорректный опыт');
  const r={count,directOnly,generated:0,samples:0,alarms:0,timely:0,archived:0,lost:0,
           ble:0,local:0,peakLocal:0,peakSource:0,finish:null,trace:[]};
  const observe=(stage,item,t)=>{
    if(item.t<=warm||item.t>restore)return;
    if(stage==='created'){
      r.generated++;r[item.alarm?'alarms':'samples']++;
    }else if(stage==='lost')r.lost++;
    else {
      if(stage==='L')r.local++;
      if(stage==='B')r.ble++;
      if(item.alarm&&stage!=='upload'&&t-item.t<=15)r.timely++;
      if(!item.alarm&&stage!=='L')r.archived++;
    }
  };
  const m=new Simulation(count,{rate,directOnly,observe,quiet:true});
  function cut(on){
    if(fault==='cloud'||fault==='isolation')m.cloud=!on;
    if(fault==='isolation')m.local=!on;
    if(fault==='wifi')m.setGroup(0,count,'wifi',!on,true);
  }
  for(let t=2;t<=restore+window;t++){
    if(t===warm+1)cut(true);
    if(t===restore+1)cut(false);
    m.tick(t>warm&&t<=restore?5:0);
    if(t<=warm)continue;
    let pending=0;
    for(const n of m.nodes)pending+=n.q.length;
    r.peakSource=Math.max(r.peakSource,pending);
    r.peakLocal=Math.max(r.peakLocal,m.spool.length);
    if(t>=restore&&r.samples&&r.finish===null&&r.archived===r.samples)r.finish=t-restore;
    if((t-warm)%5===0||t===restore||t===restore+window)r.trace.push([t-warm,pending,m.spool.length,r.archived]);
  }
  r.alarmPct=r.alarms?100*r.timely/r.alarms:null;
  r.archivePct=r.samples?100*r.archived/r.samples:null;
  return r;
}
if(typeof module!=='undefined')module.exports=Object.assign(Simulation,{trial,TRIAL_SIZES});
