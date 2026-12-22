'use strict';
const $=q=>document.querySelector(q);
const teal='#4ce1c3', purple='#b19aff', blue='#72b3ff', amber='#f9b86a', red='#ff818a', dim='#91a1b7';
const compactTime=v=>new Date(v*1000).toLocaleTimeString('ru-RU',{hour12:false});
const elapsed=sec=>[Math.floor(sec/3600),Math.floor(sec/60)%60,Math.floor(sec)%60].map(x=>String(x).padStart(2,'0')).join(':');
const num=n=>n.toLocaleString('ru-RU',{maximumFractionDigits:1});
const esc=s=>String(s).replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
const colored=(c,text)=>'<span style="color:'+c+'">'+text+'</span>';
const badge=(text,color=teal)=>'<span class="badge" style="color:'+color+'"><i class="dot"></i>'+esc(text)+'</span>';
const key=(c,text,dash=false)=>'<span class="key"><b style="color:'+c+'" class="'+(dash?'dash':'')+'"></b>'+text+'</span>';
const tile=(name,c)=>'<span style="color:'+c+'" class="tile">'+icon(name,22)+'</span>';
const line=(label,text)=>'<div class="line"><span>'+label+'</span><strong>'+text+'</strong></div>';
const unit=s=>'<span class="unit">'+s+'</span>';
const empty=()=>({nodes:['A','B'].map((id,i)=>({id,online:false,count:0,port:'COM'+(i+3),meta:{},values:{},rate:0,state:'Нет данных'})),events:[],servers:{},traffic:[]});
let live=empty(),sim=new Simulation(), mode='',selected=0,pause=false,listen=true,connection='waiting',speed=1;
let lastMap='',lastLiveCounts=[],lastLiveAcks=[],lastSimStep=0,configKey='',requesting=false,version=0,credit=0;
const mobile=()=>window.innerWidth<670;
const simOn=()=>mode!=='live';
const fleet=()=>mode==='fleet', comparing=()=>mode==='compare';
const sessions={sim:{sim,selected,pause,speed}, fleet:{sim:new Simulation(128),selected:0,pause:false,speed:1}};
const rates=[8,16,32,64,128,256,512,1024];
const options=(a,unit='')=>a.map(v=>'<option value="'+v+'">'+v+unit+'</option>').join('');
const groupName=i=>'Группа '+String(i+1).padStart(2,'0');
let compareRows=[],comparisonConfig=null,selectedTrial=16,groupOpen=false;
const modeFromHash=()=>['sim','fleet','compare','live'].includes(location.hash.slice(1))?
  location.hash.slice(1):location.protocol==='file:'?'sim':'live';
const nodes=()=>simOn()?sim.nodes:live.nodes;
const routeName={C:'Напрямую в облако',B:'Обход через BLE',L:'Локальный сервер',off:'Нет питания',wait:'Проверка канала',queue:'Запись в память'};
const routeColor={C:teal,B:purple,L:amber,off:red,wait:amber,queue:amber};
const nodeName=n=>n.id[0]==='A'?'Охранный узел':'Телеметрия';
const nodeColor=n=>n.id[0]==='A'?teal:purple;
const metric=(name,label,value,c)=>'<div class="metric">'+tile(name,c)+'<div><div class="metric-head">'+label+'</div><div class="value">'+value+'</div></div></div>';
const dashes='—';
const wasOnline=()=>live.nodes.filter(n=>n.online).length;
function summary(){
  const m=simOn(), s=sim.stats, online=m?sim.nodes.filter(n=>n.power).length:wasOnline();
  $('#status').innerHTML=m?badge(pause?'Пауза':'Идёт имитация',pause?amber:purple):badge(!listen?'Порты свободны':connection==='waiting'?'Подключение':online===2?'Стенд подключён':online?'Один узел в сети':'Нет связи',online===2?teal:amber);
  $('#clock').textContent=m?elapsed(sim.time):compactTime(Date.now()/1000);
  $('#mapnote').textContent=m?'T + '+elapsed(sim.time):'USB · 115200 бод';
  $('#metrics').innerHTML=metric('network',m?'С питанием':'Активные узлы',online+unit('/ '+nodes().length),teal)+(m?
    metric('cloud','В облаке',num(s.cloud),blue)+metric('ble','Через BLE',num(s.ble),purple)+metric('layers','В очередях',num(sim.backlog),amber):
    metric('layers','Получено снимков',num(live.nodes.reduce((v,n)=>v+n.count,0)),blue)+metric('flow','Поток данных',online?num(live.nodes.reduce((v,n)=>v+(n.online?n.rate:0),0))+unit('сним./с'):dashes,purple)+metric('shield','Режим охраны',live.nodes[0].online?(live.nodes[0].values.armed?'Охрана':'Ожидание'):dashes,amber));
  const banner=$('#banner');
  const msg=m?'':!listen?'Чтение приостановлено. Через 4 секунды порты освободятся, если нет других открытых панелей.':connection==='lost'?'Нет связи с локальным приёмником. Запустите monitor.py или откройте «Имитацию».':live.nodes.some(n=>n.state==='Нужен pyserial')?'Для чтения USB установите pyserial в окружение Python.':live.nodes.some(n=>n.state==='Проверьте порт')?'Проверьте соответствие портов узлам A и B.':live.nodes.some(n=>n.state==='Порт занят или отключён')?'Нет доступа к USB. Проверьте подключение и закройте другие программы, использующие COM-порты.':'';
  banner.hidden=!msg;banner.textContent=msg;
}
function configure(){
  const list=nodes(),m=simOn();
  if(selected>=list.length)selected=0;
  const cfg=mode+':'+list.length;
  if(configKey!==cfg){
    $('#scale').innerHTML=options(fleet()?[32,64,128,256,512,1024]:[2,4,8,16,32,64]);
    $('#pick').innerHTML=fleet()?array(8,i=>'<option value="'+i+'">'+groupName(i)+'</option>')+'<option value="-1">Все группы</option>':list.map((n,i)=>'<option value="'+i+'">Узел '+n.id+'</option>').join('');
    configKey=cfg;
    $('#legend').innerHTML=m?key(teal,'Напрямую')+key(purple,'BLE',true)+key(amber,'Резерв')+key(blue,'Выгрузка'):key(teal,'Охрана')+key(purple,'Телеметрия')+key(dim,'Нет данных',true);
    $('#plotlegend').innerHTML=m?key(teal,'Прямой путь')+key(purple,'BLE')+key(amber,'Локально'):'<span id="ratelegend"></span>';
  }
  $('#pick').value=selected;
  $('#speed').value=speed;
  $('#diagramTitle').textContent=fleet()?'8 групп × '+sim.nodes.length/8+' узл.':'Топология сети';
  $('#source').textContent=m?'Программная модель · '+list.length/2+' '+(list.length===2?'пара':list.length<=8?'пары':'пар')+' A → B · только в браузере':(live.control?'Управление · ':'Только чтение · ')+live.nodes.map(n=>n.port).join(' / ')+' · показания UART';
  $('#sideTitle').textContent=fleet()?'Управление':m?'Управление моделью':'Параметры узла';
  $('#plotTitle').textContent=m?'Доставка записей':'Поток данных';
  $('#title').textContent=fleet()?'Масштабирование сети':m?'Имитация сети':'Мониторинг сети';
  $('#liveactions').hidden=m;$('#simactions').hidden=!m;
  $('#scale').value=sim.nodes.length;
  $('#pause').innerHTML=icon(pause?'play':'pause',16)+(pause?'Пуск':'Пауза');
  $('#listen').innerHTML=icon('plug',16)+(listen?'Освободить порты':'Подключить USB');
  $('#listen').title=listen?'Освободить порты':'Подключить USB';
  $('#listen').setAttribute('aria-label',$('#listen').title);
}
function details(rebuild=false){
  if(fleet())return groupDetail(rebuild);
  const n=nodes()[selected], m=simOn(), guard=n.id[0]==='A', v=n.values||{}, panel=$('#details');
  const tag=()=>m?badge(n.power?'Вкл':'Выкл',n.power?teal:red):badge(n.online?'На связи':'Нет данных',n.online?teal:dim);
  const title='<div class="role">'+tile(guard?'shield':'signal',nodeColor(n))+'<div><h3>'+nodeName(n)+'</h3><div class="sm">ESP32-'+(guard?'SS':'CL')+' · '+esc(m?n.id:n.port)+'</div></div><div id="nodetag" class="badge">'+tag()+'</div></div>';
  if(!m){
    const val=(name,label,x,u)=>'<div class="cell"><div class="metric-head">'+colored(nodeColor(n),icon(name,15))+label+'</div><div class="val">'+(x==null?'—':num(x)+unit(u))+'</div></div>';
    const meta=n.meta;
    panel.innerHTML=title+'<div class="readings">'+val('thermometer','Температура',v.temp,'°C')+val('humidity','Влажность',v.hum,'%')+val('gauge','Давление',v.press,'гПа')+
     (guard?val('ruler','Расстояние',v.distance,'см')+val('sun','Освещённость',v.light,'АЦП'):'')+val('layers','Снимки',n.count,'шт.')+'</div>'+
     line('Последний снимок',n.age==null?esc(n.state):n.age<1?'Только что':Math.floor(n.age)+' с назад')+
     line('Часы DS3231',meta.rtc?esc(meta.rtc)+(meta.clock?' · '+esc(meta.clock):''):'Нет данных')+
     line('Wi-Fi',meta.wifi==null?'Нет данных':meta.wifi?'Есть IP':'Нет IP')+
     (meta.ble!=null?line('Соединение BLE',meta.ble?colored(teal,'Есть'):'Нет'):'')+
     (guard&&meta.siren!=null?line('Сирена',meta.siren?colored(red,'Включена'):'Выключена'):'')+
     (meta.path?line('Выбор пути',esc(meta.path)):'')+
     (meta.route?line('Последняя квитанция',esc({C:'Напрямую в C',B:'Через B в C',L:'Записано на L'}[meta.route])):'')+(meta.queue!=null?line('Очередь / потери',meta.queue+' / '+meta.lost):'')+
     (meta.ble!=null?'':'<p class="note">'+(n.online?'Статусы часов и Wi-Fi обновляются по сообщениям платы.':esc(n.state)+' · непрерывность питания не подтверждена.')+'</p>');
    return;
  }
  if(rebuild||!$('#route')){
    const toggle=(k,ico,text)=>'<button role="switch" aria-checked="false" class="tog" data-toggle="'+k+'">'+icon(ico,17)+text+'<i class="switch"></i></button>';
    panel.innerHTML=title+'<div class="controlset">'+toggle('power','power','Питание')+toggle('wifi','wifi','Wi-Fi')+toggle('ble','ble','Bluetooth LE')+'</div>'+
      '<div id="route"></div><div class="controlset">'+toggle('cloud','cloud','Облако C')+toggle('local','server','Локальный сервер L')+'</div>'+
      '<div id="simsummary"></div><button id="alarm">'+icon('bell',16)+'Тестовая тревога</button>';
  }
  $('#nodetag').innerHTML=tag();
  panel.querySelectorAll('[data-toggle]').forEach(btn=>{
    const k=btn.dataset.toggle,global=k==='cloud'||k==='local';
    btn.setAttribute('aria-checked',global?sim[k]:n[k]);
    btn.disabled=!global&&!n.power&&k!=='power';
  });
  $('#route').innerHTML=line('Маршрут',colored(routeColor[n.route],routeName[n.route]))+
    line('Очередь узла / потери',n.q.length+' / '+n.loss);
  $('#simsummary').innerHTML='<span>Очередь L · '+sim.spool.length+'</span><span>Потери сети · '+sim.stats.lost+'</span>';
  $('#alarm').disabled=!n.power||!guard;
  $('#alarm').title=guard?'Создать тревогу в очереди':'Тревоги генерирует узел A';
  $('#alarm').hidden=!guard;
}
function logRows(limit){
  const list=simOn()?sim.events:live.events;
  return list.slice(0,limit).map(e=>'<div class="event"><i class="dot" style="color:'+({data:blue,warn:amber,error:red,ok:teal}[e.kind]||dim)+'"></i><time>'+(simOn()?elapsed(e.t):compactTime(e.t))+'</time><code>'+esc(e.src)+'</code><span>'+esc(e.text)+'</span></div>').join('')||'<div class="empty">Событий пока нет</div>';
}
function plot(){
  const m=simOn(),len=+$('#period').value;
  const rows=(m?sim.history:live.traffic.map(v=>[v])).slice(-len);
  while(rows.length<len)rows.unshift([0,0,0]);
  const max=Math.max(4,Math.ceil(Math.max(...rows.flat())/4)*4);
  const w=Math.max(250,$('#plot').clientWidth-30),h=162,r=w-12,l=29,t=12,b=132;
  const X=i=>l+(r-l)*i/(len-1), Y=v=>b-(b-t)*v/max;
  let svg='<svg viewBox="0 0 '+w+' '+h+'">';
  for(let i=0;i<5;i++){
    const v=i*max/4,y=Y(v);
    svg+='<text x="'+(l-7)+'" y="'+(y+4)+'" text-anchor="end">'+v+'</text><path d="M'+l+' '+y+'H'+r+'" stroke="#2a3545" stroke-dasharray="3 4"/>';
  }
  for(let i=0;i<=5;i++)svg+='<text y="154" x="'+(l+(r-l)*i/5)+'" text-anchor="'+(i===0?'start':i===5?'end':'middle')+'">'+(i===5?'сейчас':'−'+len*(5-i)/5+' с')+'</text>';
  const colors=m?[teal,purple,amber]:[teal];
  colors.forEach((c,j)=>{
    const seq=rows.map(row=>row[j]||0);
    if(!seq.some(Boolean))return;
    const curve=seq.map((v,i)=>(i?'L':'M')+X(i)+' '+Y(v)).join(' ');
    svg+='<defs><linearGradient id="grad'+j+'" x2="0" y2="1"><stop stop-color="'+c+'" stop-opacity=".25"/><stop offset="1" stop-color="'+c+'" stop-opacity=".01"/></linearGradient></defs>'+
      '<path d="'+curve+'V'+b+'H'+l+'Z" fill="url(#grad'+j+')"/><path d="'+curve+'" stroke="'+c+'" stroke-linejoin="round" fill="none" stroke-width="2"/><circle cx="'+r+'" cy="'+Y(seq.at(-1))+'" r="3" fill="'+c+'"/>';
  });
  if(!m)$('#ratelegend').innerHTML=key(teal,'Снимки в секунду · USB');
  $('#plot').innerHTML=svg+'</svg>';
}


// The map is rebuilt only for topology changes. Packets move along the very same SVG paths.
const reduce=window.matchMedia('(prefers-reduced-motion: reduce)');
let animated=[],routes=new Map();
function packet(id,count=1){
  const edge=routes.get(id);
  if(!edge||animated.length>230)return;
  const {path,c}=edge;
  const p=document.createElementNS('http://www.w3.org/2000/svg','g');
  const radius=count>1?4.8:3.6;
  p.innerHTML='<circle r="9" fill="'+c+'" opacity=".14"/><circle r="'+radius+'" fill="'+c+'" stroke="white" stroke-width=".8"/>';
  $('#particles').appendChild(p);
  animated.push({p,path,id,length:path.getTotalLength(),start:performance.now(),duration:reduce.matches?300:(simOn()?1450/Math.sqrt(speed):1420)});
}
function move(ts){
  animated=animated.filter(a=>{
    if(simOn()&&pause){a.start+=ts-(a.prev||ts)}
    a.prev=ts;
    const f=Math.max(0,(ts-a.start)/a.duration);
    if(f>1||!a.p.isConnected){a.p.remove();return false;}
    const pos=a.path.getPointAtLength(a.length*(reduce.matches? .5:f));
    a.p.setAttribute('transform','translate('+pos.x+' '+pos.y+')');
    return true;
  });
}
function topology(force=false){
  if(comparing())return;
  if(fleet())return networkDiagram(force);
  const list=nodes(),m=simOn(), many=m&&list.length>4, tiny=m&&list.length>16;
  const host=$('#view'),w=host.clientWidth,h=host.clientHeight;
  const servers=Object.keys(live.servers).length>0||list.some(n=>n.meta?.route);
  const expanded=m||servers;
  const small=w<560;
  const fingerprint=JSON.stringify([w,h,mode,selected,expanded, m?[sim.cloud,sim.local,sim.standby,sim.spool.length]:live.servers,
    list.map(n=>m?[n.route,n.power,n.wifi,n.ble,n.q.length]:[n.online,n.meta.route,n.port])]);
  if(!force&&fingerprint===lastMap)return;
  lastMap=fingerprint;
  const scheme=$('#scheme');
  const activeId=document.activeElement?.dataset?.node;
  scheme.setAttribute('viewBox','0 0 '+w+' '+h);
  const x1=w*(small?.22:.205),x2=w*(small?.78:.795);
  const ya=h*.23,yb=h*.73,mid=h*.5;
  let edges='',labels='',art='',spots=[],iEdge=0;
  let edgeInfo=[];
  const scale=Math.min(small?.72:1.13,h/355,w/(expanded?610:556));
  function txt(x,y,text,size=14,cls='',attrs=''){
    return '<text x="'+x+'" y="'+y+'" font-size="'+size+'" text-anchor="middle" class="'+cls+'" '+attrs+'>'+esc(text)+'</text>';
  }
  function link(name,d,color,on,dashed=false,opacity=1){
    const c=on?color:'#526077',id='edge'+iEdge++;
    edges+='<path d="'+d+'" id="'+id+'" stroke="'+c+'" stroke-width="'+(many?1.3:2)+'" fill="none" stroke-opacity="'+(on?.7:.45)*opacity+'" '+(dashed||!on?'stroke-dasharray="6 6"':'')+' stroke-linecap="round"/>';
    edgeInfo.push({name,id,c});
  }
  function tag(x,y,label,c){
    if(small&&w<315)return;
    const tw=label.length*(small?6.6:7.45)+19;
    labels+='<g style="color:'+c+'"><rect x="'+(x-tw/2)+'" y="'+(y-11)+'" width="'+tw+'" height="22" rx="6" fill="#121c28" stroke="currentColor" stroke-opacity=".35"/>'+txt(x,y+4,label,12,'linktext',small?'style="font-size:10px"':'')+'</g>';
  }
  function machine(id,x,y,body,sub,active,color,k=scale,click=null){
    const size=small?12:15, titleY= Math.round((id==='PC'?62:54)*k)+(small?4:6);
    const ww=Math.min(id==='PC'?186:162,small?w*.335:w*.36);
    const button=click!==null;
    const highlight=button&&selected===click;
    const half=id==='PC'?52:47;
    const kind=button?'data-node="'+click+'"':m?'data-service="'+id+'"':'';
    art+='<g transform="translate('+x+' '+y+')" style="color:'+color+'" '+((button||m)?'tabindex="0" role="button" aria-label="'+esc(body)+'" '+kind:'')+' class="'+(button||m?'node':'')+(highlight?' selected':'')+'">'+
      '<rect class="outline" fill="none" x="'+(-ww/2)+'" y="'+(-half*k-7)+'" width="'+ww+'" height="'+(titleY+half*k+36)+'" rx="15"/>'+
      '<g class="'+(active?'':'dim')+'" transform="scale('+k+')"><use href="#art'+id+'"/></g>'+
      txt(0,titleY,body,size,'',!active?'style="fill:#8394ac"':'')+
      txt(0,titleY+18,sub,12,'sub','style="font-size:'+(small?10.5:12)+'px;fill:'+(active?color:dim)+'"')+'</g>';
  }
  const curve=(x,y,u,v)=>'M'+x+' '+y+' C'+(x+(u-x)*.55)+' '+y+' '+(x+(u-x)*.45)+' '+v+' '+u+' '+v;
  if(!m){
    const pcx=w*(servers?.5:.758),pcy=h*.47;
    list.forEach((n,i)=>{
      const x=servers?w*.16:x1,y=i?yb:ya;
      const endX=pcx-50*scale,endY=pcy+(i?17:-17)*scale;
      const startX=x+58*scale;
      link(n.id,curve(startX,y,endX,endY),nodeColor(n),n.online);
      if(!servers)tag((startX+endX)/2,(y+endY)/2-18,(small?'':'USB · ')+n.port,n.online?nodeColor(n):dim);
      machine(n.id,x,y,small?'Узел '+n.id:nodeName(n),n.online?(servers?n.port:'ESP32-'+(i?'CL':'SS')+' · '+n.id):'Нет данных',n.online,nodeColor(n),scale,i);
    });
    machine('PC',pcx,pcy,small?'Монитор':'USB-монитор',wasOnline()+'/2 '+(small?'USB':'подключено'),!!wasOnline(),teal,scale*(servers?.78:1.12));
    if(servers) {
      list.forEach((n,i)=>{
        const route=n.meta.route;
        if(!route)return;
        const y=i?yb:ya;
        const destY=route==='L'?yb:ya,sy=route==='L'?h*.97:h*.04;
        link('ack'+n.id,'M'+(w*.16)+' '+y+' Q'+(w*.31)+' '+sy+' '+(w*.52)+' '+sy+' T'+x2+' '+destY,
             route==='L'?amber:route==='B'?purple:blue,true,true);
      });
      ['C','L'].forEach((role,i)=>{
        const s=live.servers[role];
        machine(role,x2,i?yb:ya,i?'Сервер L':'Облако C',s?.ok?(s.mode==='all'?'Приём закрыт':i?'Очередь '+s.backlog:s.count+' записей'):'Нет статуса',s?.ok&&s.mode!=='all',i?amber:blue,scale*.86);
      });
    }
  }else{
    const four=list.length===4;
    const sourceX=x1,serverX=x2;
    const cols=many?(list.length===8?2:list.length===16?4:list.length===32?4:8):1;
    const rows=Math.ceil(list.length/cols);
    const cw=w*(small?.59:.56)/cols,ch=(h-14)/rows;
    const r=Math.min(cw*.405,ch*.404,tiny?19:29);
    list.forEach((n,i)=>{
      const col=i%cols,row=Math.floor(i/cols);
      const x=many?w*.035+(col+.5)*cw:sourceX;
      const y=many?7+(row+.5)*ch:four?h*(.125+.25*i):i?yb:ya;
      spots.push({x,y});
    });
    const sx=serverX-53*scale;
    // Keep an inactive path visible on the two-node stand to explain failover.
    for(let i=0;i<list.length;i++){
      const n=list[i],peer=sim.peer(n),p=spots[i],q=spots[i^1],{x,y}=p;
      const start=x+(many?r:four?30:52*scale);
      const active=n.route;
      const dest=active==='L'?yb:ya;
      const focus=!many||i===selected;
      const via=n.guard&&active==='B';
      if(n.guard&&(via||!many)){
        const d=many?'M'+x+' '+y+' L'+q.x+' '+q.y:
          'M'+(x-18*scale)+' '+y+' C'+(w*.01)+' '+y+' '+(w*.01)+' '+q.y+' '+(q.x-18*scale)+' '+q.y;
        link(n.id+'ble',d,purple,via,true);
        if(!many&&!four)tag(w*(small?.089:.074),(y+q.y)/2,'BLE',via?purple:dim);
      }
      if(!via){
        const enabled=active==='L'||active==='C';
        const k=active==='L'?amber:teal;
        link(n.id,curve(start,y,sx,dest),k,enabled,false,focus?1:.32);
        if(enabled&&!many&&!four){
          const frac=i?.62:.39;
          tag(start+(sx-start)*frac,y+(dest-y)*frac-18,active==='C'?'Wi-Fi':'LAN',k);
        }
      }
      if(!many&&!four&&active!=='L')link(n.id+'backup',curve(start,y,sx,yb),amber,false,true,.74);
      if(many){
        const col=routeColor[active],off=!n.power,me=i===selected;
        art+='<g transform="translate('+x+' '+y+')" class="node" role="button" tabindex="0" aria-label="Узел '+n.id+'" data-node="'+i+'" style="color:'+col+'">'+
          '<circle r="'+(r+2.6)+'" fill="#101721" stroke="'+(me?'#ffffff':'transparent')+'" stroke-width="1.5"/>'+
          '<circle r="'+r+'" fill="'+(off?'#33202a':'#182434')+'" stroke="'+col+'" stroke-width="1.5"/>'+
          txt(0,4,n.id,Math.min(13,r*.9),'','style="fill:'+col+'"')+(n.q.length?'<circle cx="'+(.7*r)+'" cy="'+(-.7*r)+'" r="3" fill="'+amber+'"/>':'')+'</g>';
      }else if(four){
        art+='<g class="node" transform="translate('+x+' '+y+')" role="button" tabindex="0" aria-label="Узел '+n.id+'" data-node="'+i+'" style="color:'+nodeColor(n)+'"><rect x="-45" y="-32" width="90" height="65" rx="10" fill="#131e2c" stroke="'+(selected===i?nodeColor(n):'#324559')+'"/><use href="#art'+n.id[0]+'" transform="translate(0 -8) scale(.51)" class="'+(!n.power?'dim':'')+'"/>'+txt(0,24,n.id+' · '+n.q.length,12)+'</g>';
      }else machine(n.id,x,y,small?'Узел '+n.id:nodeName(n),!n.power?'Выключен':n.id+' · '+(n.q.length?'очередь '+n.q.length:(active==='B'?'BLE':active==='L'?'LAN':active==='C'?'Wi-Fi':'ожидание')),n.power,nodeColor(n),scale,i);
    }
    const bx=serverX+w*.138;
    const replay=sim.cloud&&sim.local&&(sim.spool.length>0||sim.flows.some(f=>f.src==='L'));
    link('L','M'+serverX+' '+yb+' C'+bx+' '+yb+' '+bx+' '+ya+' '+serverX+' '+ya,blue,replay,true);
    if(!small&&!many)tag(w*.921,mid,'L → C',replay?blue:dim);
    const k=scale*(small?.85:.91);
    machine('C',serverX,ya,small?'Облако C':'Облако · C',sim.cloud?'В сети':'Отключено',sim.cloud,blue,k);
    machine('L',serverX,yb,small?'Сервер L':'Сервер · L',!sim.local?'Отключён':sim.standby?'Ожидание':'Очередь '+sim.spool.length,sim.local&&!sim.standby,amber,k);
  }
  scheme.innerHTML=artwork()+edges+'<g id="particles"></g>'+labels+art;
  routes.clear();
  edgeInfo.forEach(e=>routes.set(e.name,{path:document.getElementById(e.id),c:e.c}));
  for(const a of animated){
    const edge=routes.get(a.id);
    if(edge&&a.path.getAttribute('d')===edge.path.getAttribute('d')&&edge.path.getAttribute('stroke-dasharray')===a.path.getAttribute('stroke-dasharray')&&edge.c===a.p.firstElementChild.getAttribute('fill')){
      a.path=edge.path;$('#particles').appendChild(a.p);
    }
  }
  if(activeId!=null)scheme.querySelector('[data-node="'+activeId+'"]')?.focus({preventScroll:true});
}
function animateData(){
  if(fleet())return groupPackets();
  if(!simOn()){
    live.nodes.forEach((n,i)=>{
      if(n.online&&lastLiveCounts[i]!==n.count)packet(n.id);
      if(n.meta.route&&lastLiveAcks[i]!==n.meta.ack)packet('ack'+n.id);
      lastLiveCounts[i]=n.count;lastLiveAcks[i]=n.meta.ack;
    });
  }else if(lastSimStep!==sim.time){
    lastSimStep=sim.time;
    for(const f of sim.flows){
      if(f.to==='B'){
        packet(f.src+'ble',f.count);
        const other=sim.peer(sim.nodes.find(n=>n.id===f.src)).id;
        const versionAtStart=version;
        setTimeout(()=>{if(version===versionAtStart&&simOn()&&!pause&&sim.nodes.find(n=>n.id===other)?.route==='C')packet(other,f.count)},1200/Math.sqrt(speed));
      }else packet(f.src,f.count);
    }
  }
}

function refresh(rebuild=false){
  renderBench();
  if(comparing())return renderComparison();
  configure();summary();details(rebuild);topology();animateData();plot();
  $('#log').innerHTML=logRows(5);
}
async function poll(){
  if(requesting||simOn()||!listen||location.protocol==='file:')return;
  const stamp=version;
  requesting=true;
  try{
    const response=await fetch('/api/state',{cache:'no-store',headers:{'X-Stand':'view'},signal:AbortSignal.timeout(2500)});
    if(!response.ok)throw Error('offline');
    const data=await response.json();
    if(stamp!==version)return;
    live=data;connection='ok';
  }catch{
    if(stamp!==version)return;
    live=empty(); connection='lost';
  }finally{requesting=false}
  refresh();
}
function selectMode(name){
  if(name===mode)return;
  if(sessions[mode])sessions[mode]={sim,selected,pause,speed};
  if($("#dialog").open)$("#dialog").close();
  animated=[];mode=name;version++;selected=0;lastMap='';lastSimStep=0;credit=0;configKey='';
  if(sessions[name])({sim,selected,pause,speed}=sessions[name]);
  $('#subnav').hidden=!simOn();
  $('#trialPanel').hidden=!comparing();$('#observation').hidden=comparing();
  $('#details').hidden=fleet();$('#groupDetail').hidden=!fleet();
  $('#pick').setAttribute('aria-label',fleet()?'Выбрать группу':'Выбрать узел');
  document.body.classList.toggle('fleet',fleet());
  document.querySelectorAll('[data-sub]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.sub===mode));
  document.body.classList.toggle('sim',simOn());
  document.querySelectorAll('nav button').forEach(b=>{
    b.classList.toggle('active',b.dataset.mode===(simOn()?'sim':'live'));
    b.setAttribute('aria-pressed',b.dataset.mode===(simOn()?'sim':'live'));
  });
  if(!simOn()){
    live=empty();connection=location.protocol==='file:'?'lost':'waiting';lastLiveCounts=[];lastLiveAcks=[];poll();
  }
  refresh(true);
}
function pick(index){
  selected=index;
  if($('#map').classList.contains('full'))expand();
  refresh(true);
}
function toggle(k){
  if(!simOn())return;
  if(k==='cloud'||k==='local')sim.server(k);
  else sim.toggle(selected,k);
  refresh();
}
function modal(title,body){
  $('#dialogTitle').textContent=title;
  $('#dialogBody').innerHTML=body;
  $('#dialog').showModal();
}
function reset(size){
  animated=[];sim=new Simulation(size,{rate:sim.rate});credit=0;lastSimStep=0;selected=0;
  pause=false;version++;lastMap='';refresh(true);
}
function expand(){
  const full=$('#map').classList.toggle('full');
  $('#expand').innerHTML=icon(full?'close':'zoom');
  $('#expand').title=full?'Свернуть':'Развернуть схему';
  $('#expand').setAttribute('aria-label',$('#expand').title);
  topology(true);
}
document.querySelectorAll('[data-icon]').forEach(x=>x.outerHTML=icon(x.dataset.icon));
document.querySelectorAll('nav button').forEach(b=>b.onclick=()=>{
  if(b.dataset.mode==='sim'&&simOn())return;
  location.hash=b.dataset.mode; selectMode(b.dataset.mode);
});
document.querySelectorAll('[data-sub]').forEach(b=>b.onclick=()=>{location.hash=b.dataset.sub;selectMode(b.dataset.sub)});
window.onhashchange=()=>selectMode(modeFromHash());
$('#pick').onchange=e=>pick(+e.target.value);
$('#scheme').addEventListener('click',e=>{
  const n=e.target.closest('[data-node]'), s=e.target.closest('[data-service]');
  if(n)pick(+n.dataset.node);
  if(s&&simOn())toggle(s.dataset.service==='C'?'cloud':'local');
});
$('#scheme').addEventListener('keydown',e=>{
  if(e.key===' '||e.key==='Enter'){e.preventDefault();e.target.dispatchEvent(new MouseEvent('click',{bubbles:true}))}
});
$('#details').onclick=e=>{
  if(!simOn())return;
  const btn=e.target.closest('[data-toggle]');
  if(btn)toggle(btn.dataset.toggle);
  if(e.target.closest('#alarm')){sim.generate(nodes()[selected],true);refresh()}
};
$('#listen').onclick=()=>{
  listen=!listen;version++;live=empty();connection='waiting';refresh();if(listen)poll();
};
$('#scale').onchange=e=>{
  const n=+e.target.value;
  sim.resize(n);sim.reroute();version++;lastMap='';refresh(true)
};
$('#pause').onclick=()=>{pause=!pause;credit=0;refresh()};
$('#reset').onclick=()=>reset(sim.nodes.length);
$('#speed').onchange=e=>{speed=+e.target.value;credit=0};
$('#period').onchange=plot;
$('#all').onclick=()=>modal('Журнал событий',logRows(250));
$('#help').onclick=()=>comparing()?method():modal('Как устроена панель',simOn()?
  (fleet()?'<p><strong>Управление группами.</strong> Каждая точка обозначает узел. Нажмите на группу или выберите «Все группы». Отключите Wi-Fi только на A для проверки обхода через B. Выгрузка L → C задаётся в записях за секунду. Облако и сервер общие. Изменение размера перераспределяет пары по группам.</p>':'')+
 '<p><strong>Имитация работает только в браузере.</strong> Изменения не передаются на ESP32. Выберите узел на схеме или в списке. Щелчок по серверу меняет его доступность.</p>'+
 '<p>Каждые 5 с узел создаёт измерение. Проверка маршрута начинается каждые 3 с, окно ответа 2 с. После двух неудач включается резерв, после двух успехов возвращается прямой путь. Смена режима приостанавливает модель.</p>'+
 '<p><strong>Проверка BLE.</strong> Выключите Wi-Fi на A при работающем B. Через несколько секунд A начнёт передавать через B. Выключите Bluetooth на любом из них и проследите за очередью A.</p>'+
 '<p><strong>Локальный резерв.</strong> Восстановите Wi-Fi и отключите облако. Сервер L примет записи, затем перенесёт их в C при восстановлении. Питание останавливает генерацию, очередь сохраняется. Лимиты на узел — 64 тревоги и 128 измерений.</p>'+
 '<p><strong>Масштабирование.</strong> Устройства добавляются парами A → B. Уменьшение удаляет последние пары вместе с их очередями. Сброс начинает новый опыт с текущим числом узлов. В графике учитывается первая доставка, повторная выгрузка из L исключена. Показаны условные, а не измеренные задержки.</p>':
 '<p><strong>Реальный стенд.</strong> В режиме управления кнопки отправляют команды по USB и меняют приём на серверах. Переключение вкладок не снимает отказы. Для возврата нажмите «Восстановить связь». Показания приходят из USB на скорости 115200. Каждый снимок — одна строка прошивки. Средняя скорость рассчитана за последние 5 секунд. Порт COM3 предназначен для A, COM4 для B.</p>'+
 '<p>Отсутствие свежих снимков дольше 3 с на A или 7 с на B означает потерю наблюдения. Причиной может быть питание, кабель или занятый порт. Состояние Wi-Fi и часов известно только по событиям с момента подключения. Наличие соединения BLE и состояние сирены видны, когда плата передаёт IOT STATUS. Состояние BLE означает наличие соединения, а не доступность адаптера.</p>'+
 '<p>Стрелки и точки показывают направление потока. Частые снимки объединяются в одну анимацию. Для лабораторных прошивок дополнительно читаются квитанции и очереди. Серверы отображаются при запуске с --bench или при получении квитанций.</p>'+
 '<p>Для прошивки, Serial Monitor или capture.py нажмите «Освободить порты» во всех вкладках и подождите 4 секунды. В «Имитации» на платы не поступают команды.</p>');
$('#close').onclick=()=>$('#dialog').close();
$('#dialog').onclick=e=>{if(e.target===$('#dialog'))$('#dialog').close()};
$('#expand').onclick=expand;
window.addEventListener('keydown',e=>{if(e.key==='Escape'&&$('#map').classList.contains('full'))expand()});
$('#save').onclick=()=>{
  const data=comparing()?{config:comparisonConfig,results:compareRows}:simOn()?{time:sim.time,rate:sim.rate,servers:{C:sim.cloud,L:sim.local},nodes:sim.nodes,stats:sim.stats,localQueue:sim.spool,events:sim.events,history:sim.history}:live;
  const blob=new Blob([JSON.stringify({mode,exportedAt:new Date().toISOString(),data},null,2)],{type:'application/json'});
  const el=document.createElement('a');el.href=URL.createObjectURL(blob);
  el.download='iot-'+mode+'-'+Date.now()+'.json';el.click();setTimeout(()=>URL.revokeObjectURL(el.href),5000);
};
let lastFrame=performance.now();
function frame(now){
  const delta=Math.min(1000,now-lastFrame);lastFrame=now;
  if(simOn()&&!comparing()&&!pause){
    credit+=delta*speed;
    if(credit>=1000){while(credit>=1000){credit-=1000;sim.tick()}refresh();}
  }
  move(now);requestAnimationFrame(frame);
}
function groupNodes(i=selected){
  const n=sim.nodes.length/8;
  return i<0?sim.nodes:sim.nodes.slice(i*n,(i+1)*n);
}
function groupDetail(rebuild){
  const group=groupNodes(),a=group.filter(n=>n.guard),panel=$('#groupDetail');
  if(rebuild||!$('#groupStats')){
    const sw=(attr,ico,label)=>'<button role="switch" aria-checked="true" class="tog" data-group-switch="'+attr+'">'+icon(ico,17)+label+'<i class="switch"></i></button>';
    panel.innerHTML='<div id="groupStats"></div><div class="controlset">'+sw('power','power','Питание')+sw('wifi','wifi','Wi-Fi всех узлов')+
      sw('guards','shield','Wi-Fi только у A')+sw('ble','ble','Bluetooth LE')+'</div>'+
      '<div class="line"><strong>Серверы сети</strong><span id="spoolCount"></span></div>'+
      sw('cloud','cloud','Облако C')+sw('local','server','Локальный сервер L')+
      '<label class="line rate">Выгрузка L → C<select id="groupRate" aria-label="Скорость выгрузки">'+options(rates,' зап./с')+'</select></label>'+
      '<button class="allalarms" id="groupAlarm">'+icon('bell',16)+'Тревога на всех A группы</button>';
    $('#groupRate').value=sim.rate;
    $('#groupRate').onchange=e=>{sim.setRate(+e.target.value);sim.event('L','Выгрузка · '+sim.rate+' зап./с','data');refresh()};
    $('#groupAlarm').onclick=()=>{
      let count=0;
      for(const n of groupNodes())if(n.power&&n.guard){sim.generate(n,true);count++;}
      sim.event('Сеть','Тревоги на узлах A · '+count,'warn');refresh();
    };
  }
  const cnt=key=>group.filter(n=>n.route===key).length;
  $('#groupStats').innerHTML='<div class="line groupCaption"><strong>'+group.filter(n=>n.power).length+' из '+group.length+' с питанием</strong>'+
    (selected<0?'': '<button class="flat" id="inspectGroup">Состав '+icon('arrow',14)+'</button>')+'</div>'+
    '<div class="counts">'+[['C','Напрямую'],['B','BLE'],['L','Локально']].map(([k,label])=>'<div>'+colored(routeColor[k],cnt(k))+'<small>'+label+'</small></div>').join('')+'</div>'+
    line('Очередь ESP32 / потери',num(group.reduce((sum,n)=>sum+n.q.length,0))+' / '+num(group.reduce((sum,n)=>sum+n.loss,0)));
  $('#spoolCount').textContent='В L · '+num(sim.spool.length);
  $('#groupAlarm').disabled=!a.some(n=>n.power);
  $('#groupAlarm').lastChild.textContent=selected<0?'Тревога на всех A сети':'Тревога на всех A группы';
  panel.querySelectorAll('[data-group-switch]').forEach(btn=>{
    const k=btn.dataset.groupSwitch,scope=k==='guards'?a:group;
    const flags=['cloud','local'].includes(k)?[sim[k]]:scope.map(n=>n[k==='guards'?'wifi':k]);
    const all=flags.every(Boolean),mixed=!all&&flags.some(Boolean);
    btn.setAttribute('aria-checked',all);
    btn.classList.toggle('mixed',mixed);
    btn.title=mixed?'Включено частично. Нажмите, чтобы включить у всех':all?'Отключить':'Включить';
  });
  if(groupOpen&&$('#dialog').open&&$('#members'))groupList();
}
function groupList(){
  const rows=groupNodes().map(n=>'<tr><td>'+n.id+'</td><td>'+(n.power?'Вкл':'Выкл')+'</td><td>'+(n.wifi?'Вкл':'Выкл')+'</td><td>'+(n.ble?'Вкл':'Выкл')+'</td><td>'+colored(routeColor[n.route],({off:'—',C:'C',L:'L',B:sim.peer(n).id+' → C',wait:'Поиск',queue:'Память'})[n.route])+'</td><td>'+n.q.length+'</td></tr>');
  $('#members').innerHTML=rows.join('');
}
function groupPackets(){
  if(lastSimStep===sim.time)return;
  lastSimStep=sim.time;
  const counts=new Map();
  for(const f of sim.flows){
    const idx=f.src==='L'?-1:(Number(f.src.slice(1)||1)-1)*2+(f.src[0]==='B'?1:0);
    const id=idx===-1?'L':'g'+Math.floor(idx/(sim.nodes.length/8))+f.to;
    counts.set(id,(counts.get(id)||0)+f.count);
  }
  for(const [id,count] of counts)packet(id,count);
}
function networkDiagram(force){
  const w=$('#view').clientWidth,h=$('#view').clientHeight;
  if(!w||!h)return;
  const sg=$('#scheme'), narrow=w<570, gap=narrow?5:7;
  const row=(h-8)/8, cw=Math.min(315,w*(narrow?.43:.37)), margin=narrow?7:19;
  const end=cw+margin, sx=w*(narrow?.805:.79), cy=h*.235,ly=h*.728;
  const k=Math.min(1.05,w/690,h/370);
  const mark=JSON.stringify([w,h,selected,sim.cloud,sim.local,sim.standby,sim.nodes.map(n=>n.route)]);
  if(!force&&lastMap===mark)return;
  lastMap=mark;
  const old=sg.querySelector(':focus')?.getAttribute('data-node');
  let edge='',art='',links=[];
  function lane(id,d,c,width,dash=false,opacity=.78){
    const ref='bundle'+links.length;
    edge+='<path id="'+ref+'" d="'+d+'" stroke="'+c+'" stroke-width="'+width+'" stroke-opacity="'+opacity+'" stroke-linecap="round" fill="none" '+(dash?'stroke-dasharray="5 6"':'')+'/>';
    links.push({id,ref,c});
  }
  const txt=(x,y,text,size,color,anchor='middle')=>'<text x="'+x+'" y="'+y+'" text-anchor="'+anchor+'" style="font-size:'+size+'px;fill:'+color+'">'+text+'</text>';
  for(let i=0;i<8;i++){
    const ns=groupNodes(i),y=4+(i+.5)*row, chosen=selected===i||selected<0;
    const amount=r=>ns.filter(n=>n.route===r).length;
    const powered=ns.length-amount('off');
    const ink=chosen?'#b49cff':'#465774',left=narrow?34:49,right=narrow?36:64;
    let dots='';
    const cols=Math.min(ns.length,Math.max(4,Math.min(32,Math.ceil(ns.length/4),Math.floor((cw-left-right)/4))));
    const rows=Math.ceil(ns.length/cols);
    const dx=Math.min(12,(cw-left-right)/cols),dy=Math.min(9,(row-gap-6)/rows);
    const radius=Math.min(3.1,dx*.32,dy*.36);
    const points={};
    ns.forEach((n,j)=>{
      const x=left+(cw-left-right)/2+(j%cols-(cols-1)/2)*dx,yy=(Math.floor(j/cols)-(rows-1)/2)*dy;
      const color=n.route==='queue'?red:routeColor[n.route];
      points[color]=(points[color]||'')+'M'+x.toFixed(2)+' '+yy.toFixed(2)+'h.01';
    });
    for(const [color,d] of Object.entries(points))dots+='<path d="'+d+'" stroke="'+color+'" stroke-width="'+(2*radius)+'" stroke-linecap="round"/>';
    const half=(row-gap)/2;
    art+='<g class="node bundle" data-node="'+i+'" role="button" aria-label="'+groupName(i)+'" tabindex="0" transform="translate('+margin+' '+y+')">'+
      '<rect y="'+(-half)+'" width="'+cw+'" height="'+2*half+'" rx="8" fill="'+(chosen?'#23223c':'#152030')+'" stroke="'+ink+'" stroke-opacity="'+(chosen?1:.6)+'"/>'+
      txt(narrow?7:12,4,String(i+1).padStart(2,'0'),narrow?11:13,chosen?purple:'#c7d6e8','start')+dots+
      txt(cw-9,4,narrow?powered:powered+' / '+ns.length,narrow?10:12,powered===ns.length?'#aabed4':red,'end')+'</g>';
    for(const [r,offset] of [['C',-5],['B',4],['L',6]]){
      const size=amount(r);
      if(!size)continue;
      const dest=r==='L'?ly:cy,x=sx-48*k;
      const path='M'+end+' '+(y+offset)+' C'+(end+(x-end)*.48)+' '+(y+offset)+' '+(x-(x-end)*.45)+' '+(dest+(i-3.5)*3)+' '+x+' '+(dest+(i-3.5)*2);
      lane('g'+i+r,path,routeColor[r],1+Math.sqrt(size/ns.length)*Math.min(4,Math.log2(ns.length)*.62),r==='B',chosen?.94:.43);
    }
    if(!amount('C')&&!amount('L')&&!amount('B'))lane('dead'+i,'M'+end+' '+y+'h'+(w*.08),dim,1.4,true);
  }
  const uploading=sim.local&&sim.cloud&&(sim.spool.length||sim.flows.some(f=>f.src==='L'));
  const arc=w*.986;
  lane('L','M'+sx+' '+ly+' C'+arc+' '+ly+' '+arc+' '+cy+' '+sx+' '+cy,uploading?blue:'#44536c',uploading?3:1.5,!uploading);
  for(const [id,y,name,c,on,status] of [
    ['C',cy,'Облако C',blue,sim.cloud,sim.cloud?'В сети':'Отключено'],
    ['L',ly,'Сервер L',amber,sim.local,!sim.local?'Отключён':sim.standby?'Ожидание':'Приём']]){
    art+='<g class="node" role="button" tabindex="0" aria-label="'+name+'" data-service="'+id+'" transform="translate('+sx+' '+y+')"><g style="color:'+c+'" class="'+(on?'':'dim')+'" transform="scale('+k+')"><use href="#art'+id+'"/></g>'+
    txt(0,55*k+12,name,narrow?12:15,'#edf4ff')+txt(0,55*k+30,status,narrow?11:13,on?c:dim)+'</g>';
  }
  art+=txt(w*.913,h*.5,'L → C',narrow?10:12,uploading?blue:dim);
  sg.setAttribute('viewBox','0 0 '+w+' '+h);
  sg.innerHTML=artwork()+edge+'<g id="particles"></g>'+art;
  routes.clear();
  for(const {id,ref,c} of links)routes.set(id,{path:document.getElementById(ref),c});
  if(old!=null)sg.querySelector('[data-node="'+old+'"]')?.focus({preventScroll:true});
  $('#legend').innerHTML=key(teal,'Напрямую')+key(purple,'Через BLE',true)+key(amber,'Резерв')+key(blue,'Выгрузка')+key(red,'Изоляция');
}


function method(){
  modal('Как читать результаты',
    '<p><strong>Условия сравнения.</strong> Для каждого размера сети создаются две чистые модели. В первой работают резервный сервер L и обход через B. Вторая использует только C и хранит неподтверждённое на самих ESP32.</p>'+
    '<p>60 с прогрева, затем выбранный интервал воздействия и 120 с после возврата связи. Все узлы измеряют каждые 5 с. В период воздействия каждый A дополнительно генерирует тревогу каждые 5 с. Фазы заданы одинаково для обоих вариантов.</p>'+
    '<p><strong>Тревоги.</strong> Доля тревог, принятых за 15 с с момента формирования. Учитывается первая регистрация на L или C. В сценарии обрыва Wi-Fi у A доступен только путь A → B → C. При изоляции обоих серверов возможна доставка после восстановления.</p>'+
    '<p><strong>Архив.</strong> Доля измерений интервала воздействия, поступивших в C к концу 120-й секунды восстановления. Недоставленные и потерянные остаются в знаменателе. Время завершения отсчитывается от восстановления, 0 с означает готовность на момент возврата. Остаток в очереди не равен потере.</p>'+
    '<p><strong>Ограничения.</strong> Для каждой ESP32 доступны 64 тревоги и 128 измерений. На отправку отводится до 8 записей за цикл. Проверка маршрута каждые 3 с, окно 2 с, по две неудачи и два успеха для переключения. Прямая доставка не ограничена общей полосой, а L выгружает заданное число записей в секунду. В L хранятся и тревоги, и измерения.</p>'+
    '<p>Пики очередей относятся ко всему периоду отказа и восстановления, включая фоновую телеметрию. Один детерминированный прогон на вариант. Радиопомехи, конкуренция за эфир и задержки сети не моделируются. Выводы относятся только к этим условиям.</p>');
}
function pct(v){
  if(v==null)return '—';
  if(v>99.9&&v<100)return '>99,9 %';
  if(v>0&&v<.1)return '<0,1 %';
  return num(v)+' %';
}
const finishText=v=>v.finish!=null?v.finish+' с':v.archived<v.samples?'Не завершён':'—';
function renderComparison(){
  const cfg={fault:$('#fault').value,duration:+$('#duration').value,rate:+$('#capacity').value};
  if(!comparisonConfig||Object.keys(cfg).some(k=>cfg[k]!==comparisonConfig[k])){
    comparisonConfig={...cfg,warm:60,window:120,alarmDeadline:15,samplePeriod:5,alarmPeriod:5,perNodeAlarmCapacity:64,perNodeSampleCapacity:128};
    compareRows=TRIAL_SIZES.map(n=>[trial(n,cfg),trial(n,cfg,true)]);
  }
  $('#title').textContent='Сравнение масштабов';
  $('#simactions').hidden=$('#liveactions').hidden=true;
  $('#status').innerHTML=badge('Расчёт модели',purple);
  $('#clock').textContent='20 прогонов';
  $('#source').textContent='Расчётная модель · прогрев 60 с · окно восстановления 120 с';
  $('#focusSize').value=selectedTrial;
  const measure=$('#measure').value;
  const percent=measure.endsWith('Pct');
  const top=percent?100:Math.max(1,...compareRows.flat().map(r=>r[measure]));
  const disp=x=>percent?pct(x):num(x);
  $('#barlegend').innerHTML=key(teal,'С резервом')+key(purple,'Только облако');
  const grid=array(5,i=>'<div class="guide" style="bottom:'+i*25+'%"><span>'+num(Math.round(top*i/4*10)/10)+'</span></div>');
  const bars=compareRows.map(([p,q])=>
    '<button data-size="'+p.count+'" aria-pressed="'+(p.count===selectedTrial)+'" aria-label="'+p.count+' узлов, '+esc(disp(p[measure]))+' против '+esc(disp(q[measure]))+'" title="С резервом '+esc(disp(p[measure]))+' · только облако '+esc(disp(q[measure]))+'">'+
    [p,q].map((r,i)=>'<i style="height:'+(r[measure]/top*100)+'%;background:'+(i?purple:teal)+'"></i>').join('')+
    '<span>'+p.count+'</span></button>').join('');
  $('#barplot').innerHTML=grid+'<div class="columns">'+bars+'</div><div class="xcaption">Число узлов</div>';
  const [a,b]=compareRows.find(pair=>pair[0].count===selectedTrial);
  const gap=compareRows.find(([x])=>x.archived<x.samples);
  let insight;
  if(measure==='archivePct'&&gap){
    insight='Первый неполный архив среди проверенных сетей с резервом при N = <strong>'+gap[0].count+'</strong>. Через 120 с после восстановления в облаке было '+num(gap[0].archived)+' из '+num(gap[0].samples)+' измерений.';
    if(gap[0].lost)insight+=' Проверьте потери при переполнении очередей.';
    else if(cfg.fault==='cloud')insight+=' Измените скорость выгрузки L → C и сравните результат.';
  }else if(measure==='archivePct')insight='При этих условиях архив с резервом полон на всех проверенных масштабах. Потери и задержки тревог показаны отдельно.';
  else if(measure==='alarmPct')insight='Для сети из '+a.count+' устройств за 15 секунд зарегистрировано <strong>'+num(a.timely)+' из '+num(a.alarms)+'</strong> тревог с резервом и '+num(b.timely)+' при прямой доставке.';
  else insight='Выбранный масштаб · '+a.count+' узл. С резервом <strong>'+num(a[measure])+'</strong>, только с облаком <strong>'+num(b[measure])+'</strong>. '+(measure==='lost'?'Потеря учитывается при переполнении очереди ESP32.':'Пик измеряется в записях и включает фоновую телеметрию.');
  $('#insight').innerHTML=icon('signal',19)+'<div>'+insight+'</div>';
  const two=(label,u,v)=>'<div class="duo"><span>'+label+'</span><b>'+u+'</b><b>'+v+'</b></div>';
  $('#breakdown').innerHTML=two('Показатель','Резерв','Только C')+
    two('Тревоги ≤ 15 с',pct(a.alarmPct),pct(b.alarmPct))+
    two('Архив ≤ 120 с',pct(a.archivePct),pct(b.archivePct))+
    two('Готовность архива',finishText(a),finishText(b))+
    two('Пик очереди L',num(a.peakLocal),num(b.peakLocal))+
    two('Пик на платах',num(a.peakSource),num(b.peakSource))+
    two('Потери',num(a.lost),num(b.lost))+
    '<p class="note">За интервал воздействия создано '+num(a.samples)+' измерений и '+num(a.alarms)+' тревог. Через BLE прошло '+num(a.ble)+' записей, через L — '+num(a.local)+'.</p>';
  $('#report').innerHTML='<thead><tr><th>Узлы</th><th>Вариант</th><th>Тревоги ≤ 15 с</th><th>В архиве C</th><th>Архив, %</th><th>Через BLE</th><th>Через L</th><th>Потери</th></tr></thead><tbody>'+
    compareRows.flat().map(r=>'<tr data-size="'+r.count+'" class="'+(r.count===selectedTrial?'focus':'')+'">'+
      '<td>'+r.count+'</td><td>'+colored(r.directOnly?purple:teal,r.directOnly?'Только C':'С резервом')+'</td>'+
      '<td>'+num(r.timely)+' / '+num(r.alarms)+'</td><td>'+num(r.archived)+' / '+num(r.samples)+'</td><td>'+pct(r.archivePct)+'</td><td>'+num(r.ble)+'</td><td>'+num(r.local)+'</td><td>'+num(r.lost)+'</td></tr>').join('')+'</tbody>';
}
function exportCsv(){
  const header=['Узлов','Вариант','Сценарий','Длительность, с','Выгрузка L в C, зап/с','Измерений','В архиве C за 120 с','Полнота, %','Время архива, с','Тревог','За 15 с','В срок, %','Через BLE','Через L','Пик L','Пик на платах','Потери'];
  const cfg=comparisonConfig;
  const contents=[header,...compareRows.flat().map(r=>[
    r.count,r.directOnly?'Только C':'С резервом',faults[cfg.fault],cfg.duration,cfg.rate,r.samples,
    r.archived,r.archivePct.toFixed(5).replace('.',','),r.finish??'Не завершён',r.alarms,r.timely,
    r.alarmPct.toFixed(5).replace('.',','),r.ble,r.local,r.peakLocal,r.peakSource,r.lost])];
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob(['\ufeff'+contents.map(row=>row.join(';')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
  a.download='iot-model-'+cfg.fault+'-'+cfg.duration+'s-'+cfg.rate+'.csv';
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000);
}
function initExperiments(){
  $('#fault').innerHTML=Object.entries(faults).map(([v,name])=>'<option value="'+v+'">'+name+'</option>').join('');
  $('#capacity').innerHTML=options(rates,' зап./с');
  $('#focusSize').innerHTML=options(TRIAL_SIZES,' узл.');
  for(const id of ['#fault','#capacity','#duration','#measure'])$(id).onchange=renderComparison;
  $('#focusSize').onchange=e=>{selectedTrial=+e.target.value;renderComparison()};
  $('#trialPanel').addEventListener('click',e=>{
    const col=e.target.closest('[data-size]');
    if(!col)return;
    selectedTrial=+col.dataset.size;renderComparison();
    if(col.tagName==='BUTTON')$('#barplot [aria-pressed=true]').focus({preventScroll:true});
  });
  $('#method').onclick=method;
  $('#csv').onclick=exportCsv;
  $('#groupDetail').onclick=e=>{
    if(!fleet())return;
    if(e.target.closest('#inspectGroup')){
      modal(groupName(selected)+' · '+groupNodes().length+' узл.','<div class="scroll"><table><thead><tr><th>Узел</th><th>Пит.</th><th>Wi-Fi</th><th>BLE</th><th>Путь</th><th>Очередь</th></tr></thead><tbody id="members"></tbody></table></div>');
      groupOpen=true;groupList();return;
    }
    const b=e.target.closest('[data-group-switch]');
    if(!b)return;
    const k=b.dataset.groupSwitch;
    if(k==='cloud'||k==='local')sim.server(k);
    else {
      const group=groupNodes();
      sim.setGroup(group[0].i,group.at(-1).i+1,k==='guards'?'wifi':k,b.getAttribute('aria-checked')!=='true',k==='guards');
    }
    refresh();
  };
  $('#dialog').addEventListener('close',()=>{groupOpen=false});
}


new ResizeObserver(()=>{if(!comparing()){topology();plot()}}).observe($('#view'));
initExperiments();
selectMode(modeFromHash());
setInterval(poll,500);
setInterval(()=>{if(!simOn())$('#clock').textContent=compactTime(Date.now()/1000)},1000);
requestAnimationFrame(frame);
