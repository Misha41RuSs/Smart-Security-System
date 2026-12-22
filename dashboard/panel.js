'use strict';
// This file defines the live controls. app.js owns acquisition and the simulator.
let benchBusy=false, benchMessage='', benchError=false, lastCards='';
const names={A:'Охрана',B:'Телеметрия',C:'Облако',L:'Локальный сервер'};
const actions={WIFI_OFF:'Wi-Fi отключается',WIFI_ON:'Wi-Fi подключается',BLE_OFF:'ретрансляция отключена',
  BLE_ON:'ретрансляция разрешена',TEST:'тестовая тревога записана',RESTART:'запрошен перезапуск',
  ALLOW:'приём восстановлен',BLOCK:'приём заблокирован',BLOCK_A:'запрещён прямой путь A',
  BLOCK_B:'отключены B и обход через B',HOLD:'выгрузка L → C приостановлена',LOSE:'следующая квитанция будет пропущена'};
const modes={none:'Приём открыт',all:'Приём закрыт',upload:'Пауза L → C',A:'Нет прямого A',B:'Нет B и обхода'};
const isBoard=r=>r==='A'||r==='B';
function readyTarget(r){
  return isBoard(r)?live.nodes.find(n=>n.id===r)?.meta.panel:live.servers[r]?.ok;
}
function benchCard(role){
  const node=live.nodes.find(n=>n.id===role), b=node?.meta, s=live.servers[role];
  const ready=!!readyTarget(role), off=!ready||benchBusy;
  const btn=(act,text,ban=false,attr='')=>'<button type="button" data-role="'+role+'" data-op="'+act+'" '+
    (off||ban?'disabled ':'')+attr+'>'+text+'</button>';
  const sw=(action,on,label,ban=false)=>btn(action,label+'<i class="switch"></i>',ban,
    'class="tog" role="switch" aria-label="'+label+' · '+role+'" aria-checked="'+!!on+'"');
  const color={A:teal,B:purple,C:blue,L:amber}[role];
  const count=b?b.queue:role==='L'?s?.backlog:s?.count;
  const full=ready&&b&&(b.samples>=120||b.alerts>=60);
  const hint=b?(!node.online?'Нет данных USB':!ready?'Проверьте режим «Стенд ВКР» на iPhone':
      (b.isolated?'Изоляция':b.direct?'Прямой путь':b.wifiCut?(b.wifi?'Остановка Wi-Fi':'Wi-Fi выкл.'):b.wifi?'Есть IP':'Нет IP')+
      ' · '+b.alerts+' трев. / '+b.samples+' изм.'+(full?' · мало мест':'')+(b.lost?' · потери '+b.lost:'')):
    !ready?live.bench?'Проверьте Mac и папку .bench/panel':'Запустите с --bench':
    (s.drop?'Пропуск квитанции':modes[s.mode])+(role==='L'&&s.mode==='none'?(s.standby?' · ожидание':' · активен'):'');
  let body;
  if(b){
    const protectedNode=role==='A'&&(node.values.armed||b.siren);
    body=sw(b.wifiCut?'WIFI_ON':'WIFI_OFF',ready&&!b.wifiCut,'Wi-Fi')+
      sw(b.relay?'BLE_OFF':'BLE_ON',ready&&b.relay,ready&&!b.permit?'BLE · выкл. в профиле':'Ретрансляция BLE',!b.permit)+
      '<div class="benchBtns">'+(role==='A'?btn('TEST',icon('bell',14)+'Тест',protectedNode,'title="Записать одну тревогу TEST без включения сирены"'):'')+
      btn('RESTART',icon('reset',14)+'Перезапуск',protectedNode)+'</div>';
  }else{
    const active=ready&&s.mode==='none';
    body=sw(active?'BLOCK':'ALLOW',active,'Приём пакетов')+
      (role==='L'?sw(s?.mode==='upload'?'ALLOW':'HOLD',active,'Выгрузка в C',!active&&s?.mode!=='upload'):
      '<div class="benchBtns cuts">'+['A','B'].map(id=>btn(s?.mode===id?'ALLOW':'BLOCK_'+id,
        (s?.mode===id?'Вернуть ':'Блок ')+id,!active&&s?.mode!==id,
        'title="'+(id==='A'?'Прямой путь A → C':'Передачи B и обход через B')+'"')).join('')+'</div>')+
      '<div class="benchBtns">'+btn('LOSE',icon('clock',14)+'Пропустить ACK',!active||s?.drop>0,'title="Один раз вернуть ошибку после записи пакета"')+'</div>';
  }
  return '<article style="--role:'+color+'"><div class="benchHead"><h3><span>'+role+'</span>'+names[role]+'</h3>'+
    btn('QUEUE',(role==='C'?'Архив ':role==='L'?'Пакеты ':'NVS ')+(count==null?'—':num(count))+icon('arrow',13),
        false,'class="inspect" aria-label="Открыть '+(role==='C'?'архив':'очередь')+' '+role+'"')+'</div>'+
    '<div class="benchHint'+(ready&&(!b?s.mode!=='none'||s.drop:full||b.lost||b.wifiCut||b.isolated||b.direct)?' warn':'')+'">'+esc(hint)+'</div>'+body+'</article>';
}
function renderBench(){
  const show=!simOn()&&listen&&live.control===true;
  $('#bench').hidden=!show;
  if(!show)return;
  const cards=['A','B','L','C'].map(benchCard).join('');
  if(cards!==lastCards){
    const focus=document.activeElement?.dataset;
    $('#benchCards').innerHTML=cards;
    if(focus?.op&&focus.role)$('#benchCards').querySelector('[data-role="'+focus.role+'"][data-op="'+focus.op+'"]')?.focus({preventScroll:true});
    lastCards=cards;
  }
  $('#benchNotice').textContent=benchMessage||'USB · нажмите счётчик для просмотра записей';
  $('#benchNotice').classList.toggle('warn',benchError);
  $('#recover').disabled=benchBusy||!Object.keys(names).some(readyTarget);
}
async function benchRequest(target,action,offset=0){
  if(simOn()||!live.control||!listen)throw Error('Управление недоступно.');
  const res=await fetch('/api/control',{method:'POST',headers:{'X-Stand':'control','Content-Type':'application/json'},
    body:JSON.stringify({target,action,offset}),signal:AbortSignal.timeout(7500)});
  const data=await res.json();
  if(!res.ok)throw Error(data.error||'Нет подтверждения.');
  return data;
}
function showItems(role,data,offset){
  const kind={TEST:'Тест',SAMPLE:'Замер',LIGHT:'Свет',OVERHEAT:'Перегрев',DISTANCE:'Дистанция'};
  const rows=data.rows.map(r=>{
    const values=[[r.temp,' °C'],[r.humidity,' %'],[r.pressure,' гПа'],[r.distance,' см'],[r.light,' АЦП']]
      .filter(v=>v[0]!=null).map(v=>num(v[0])+v[1]).join(' · ');
    const when=r.utc?new Date(r.utc).toLocaleString('ru-RU'):'+'+num(r.up/1000)+' с';
    const detail=r.state==='NVS'?'В памяти':role==='L'?'№'+r.batch+' · '+(r.state==='WAIT'?'Ожидает':'Конфликт'):
      ({DIRECT:'Напрямую',L:'Через L',B:'Через B'}[r.state]||r.state)+' · попыток '+r.attempts;
    return '<tr><td>'+esc(r.src)+' · '+esc(kind[r.kind])+'<br><code>'+esc(r.id)+'</code></td><td>'+esc(when)+'<br>'+esc(r.clock)+' · запуск '+r.boot+'</td><td>'+esc(values||'—')+'</td><td>'+esc(detail)+'</td></tr>';
  }).join('');
  const title=(role==='C'?'Архив C':role==='L'?'Очередь выгрузки L → C':'Очередь NVS · '+role);
  const pager=(n,t)=>'<button data-page="'+n+'" data-target="'+role+'">'+t+'</button>';
  const content='<p>Снимок на '+new Date().toLocaleTimeString('ru-RU')+' · '+(role==='L'?'Один пакет может содержать несколько записей.':'Сопоставляйте записи по идентификатору.')+'</p>'+
    (rows?'<div class="scroll"><table><thead><tr><th>Источник и событие</th><th>Время события</th><th>Показания</th><th>Состояние</th></tr></thead><tbody>'+rows+'</tbody></table></div>':
    '<p class="empty">Записей нет</p>')+pager(0,offset?'В начало':'Обновить')+(data.next>=0?pager(data.next,'Далее →'):'');
  if($('#dialog').open)$('#dialogBody').innerHTML=content;
  else modal(title,content);
  $('#dialog').classList.add('inspectDialog');
}
async function perform(target,action,offset=0){
  if(benchBusy||simOn()||!live.control||!listen)return;
  if(action==='RESTART'&&!confirm('Перезапустить ESP32 '+target+'? Временные ограничения связи сбросятся.'))return;
  if(action==='RESTORE'&&!confirm('Снять ограничения на доступных платах и серверах? Очереди сохранятся.'))return;
  const stamp=version;
  benchBusy=true;benchError=false;benchMessage='Ожидаем подтверждение…';renderBench();
  try{
    if(action==='RESTORE'){
      const roles=['A','B','L','C'];
      const results=await Promise.allSettled(roles.map(r=>readyTarget(r)?
        benchRequest(r,isBoard(r)?'RESTORE':'ALLOW'):Promise.reject(Error('offline'))));
      const failed=roles.filter((_,i)=>results[i].status==='rejected');
      benchError=failed.length>0;
      benchMessage=failed.length?'Нет подтверждения от '+failed.join(', ')+'. Проверьте связь.':'Ограничения сняты. Проверяем каналы…';
    }else{
      const data=await benchRequest(target,action,offset);
      if(stamp!==version)return;
      if(action==='QUEUE'){
        benchMessage='';
        showItems(target,data,offset);
      }else{
        if(!isBoard(target))live.servers[target]=data;
        benchMessage=target+' · '+actions[action];
      }
    }
  }catch(e){
    benchError=true;benchMessage=e.message||'Нет ответа от панели.';
    if($('#dialog').open&&$('#dialog').classList.contains('inspectDialog'))$('#dialogBody').textContent=benchMessage;
  }finally{
    benchBusy=false;
    if(stamp!==version)benchMessage='';
    renderBench();poll();
  }
}
document.querySelector('#benchCards').onclick=e=>{
  const b=e.target.closest('button[data-op]');
  if(b&&!b.disabled)perform(b.dataset.role,b.dataset.op);
};
document.querySelector('#recover').onclick=()=>perform(null,'RESTORE');
document.querySelector('#dialog').addEventListener('close',()=>$('#dialog').classList.remove('inspectDialog'));
document.querySelector('#dialogBody').addEventListener('click',e=>{
  const b=e.target.closest('[data-page]');
  if(b)perform(b.dataset.target,'QUEUE',Number(b.dataset.page));
});
