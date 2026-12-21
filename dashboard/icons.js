const paths={
  signal:'M2 12h4l4-9 4 18 4-9h4', box:'M12 2 3 7v10l9 5 9-5V7z M3 7l9 5 9-5M12 12v10',
  board:'M5 5h14v14H5z M9 9h6v6H9z M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
  export:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5', pause:'M8 5v14m8-14v14',play:'M6 4v16l13-8z',
  reset:'M3 4v6h6M3 10a9 9 0 1 1 2 8', arrow:'m9 6 6 6-6 6', down:'m6 9 6 6 6-6',
  shield:'M12 2 3 6v6q0 6 9 10 9-4 9-10V6z M8 12l3 3 5-6',wifi:'M2 8a16 16 0 0 1 20 0M5 12a11 11 0 0 1 14 0m-11 4a6 6 0 0 1 8 0m-4 4h.01',
  ble:'M6 6l12 12-6 4V2l6 4L6 18', power:'M12 2v10M6 5a9 9 0 1 0 12 0', plus:'M4 12h16M12 4v16',
  cloud:'M6 18h12a4 4 0 0 0 0-8A7 7 0 0 0 4 9a5 5 0 0 0 2 9z',server:'M3 3h18v7H3z M3 14h18v7H3z M6 6.5h2M6 17.5h2',
  network:'M9 3h6v6H9z M2 16h6v5H2zM16 16h6v5h-6zM12 9v4m-7 3v-3h14v3',
  clock:'M12 3a9 9 0 1 0 .01 0M12 7v5l3 2',
  thermometer:'M9 14V5a3 3 0 0 1 6 0v9a5 5 0 1 1-6 0M12 9v8m0 0h.01',
  humidity:'M12 2C10 6 5 10 5 15a7 7 0 0 0 14 0c0-5-5-9-7-13zM9 15q0 3 3 3',
  gauge:'M3 18a10 10 0 1 1 18 0H3z M12 14l4-5M6 13h1m10 0h1M12 6v1',
  ruler:'M2 8h20v9H2zM6 8v4m4-4v2m4-2v4m4-4v2',
  sun:'M7 12a5 5 0 1 0 10 0 5 5 0 1 0-10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1',
  layers:'m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5', danger:'M12 3 2 21h20L12 3z M12 10v4m0 3v.1',
  close:'m6 6 12 12M6 18 18 6', entries:'M8 6h13M8 12h13M8 18h13M3 6h.1M3 12h.1M3 18h.1', pulse:'M3 20v-6m6 6V4m6 16V9m6 11v-8',
  zoom:'M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5',bell:'M4 17h16l-2-3V9a6 6 0 0 0-12 0v5zM10 20q2 3 4 0',
  help:'M12 2a10 10 0 1 0 .01 0M9 9a3 3 0 1 1 5 2l-2 2v1m0 3v.1',
  eye:'M2 12Q12 -3 22 12 12 27 2 12M9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  laptop:'M4 5h16v12H4z M2 20h20', flow:'M3 7h17m-4-4 4 4-4 4M21 17H4m4-4-4 4 4 4',
  plug:'M7 3v5m10-5v5M5 8h14v3a7 7 0 0 1-14 0zM12 18v4',
  restore:'m4 12 5 5L20 6'
};
const icon=(key,size=18)=>'<svg class="icon" width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+paths[key]+'"/></svg>';
const array=(n,fn)=>Array.from({length:n},(_,i)=>fn(i)).join('');
function artwork(){
  return `<defs>
    <linearGradient id="slate" x2="0.8" y2="1"><stop stop-color="#394e65"/><stop offset="1" stop-color="#121c2c"/></linearGradient>
    <linearGradient id="pcb" x2="0.4" y2="1"><stop stop-color="#1b736e"/><stop offset="1" stop-color="#0b3239"/></linearGradient>
    <linearGradient id="violet" x2=".6" y2="1"><stop stop-color="#605799"/><stop offset="1" stop-color="#292443"/></linearGradient>
    <linearGradient id="steel" x2=".8" y2="1"><stop stop-color="#c1d9e7"/><stop offset="1" stop-color="#50758a"/></linearGradient>
    <linearGradient id="sky" x2="0.2" y2="1"><stop stop-color="#d0ecff"/><stop offset=".48" stop-color="#78b8fc"/><stop offset="1" stop-color="#3b7bda"/></linearGradient>
    <radialGradient id="halo"><stop stop-color="currentColor" stop-opacity=".18"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></radialGradient>
    <filter id="aura" x="-150%" y="-150%" width="400%" height="400%"><feGaussianBlur stdDeviation="3"/></filter>
    ${['A','B'].map((role,j)=>`<g id="art${role}">
      <ellipse cx="0" cy="8" rx="79" ry="40" fill="url(#halo)"/>
      <g transform="translate(-59,0)">
      <path d="M1 0v7l45 25q4 2 9 0l64-34v-8" fill="#0b141f" stroke="currentColor" stroke-opacity=".55"/>
      <g transform="matrix(.96 .53 -.96 .53 69 -38)">
        <rect width="52" height="72" rx="5" fill="url(#${j?'violet':'pcb'})" stroke="currentColor" stroke-width="1.35"/>
        ${[4,48].map(x=>array(11,i=>`<circle cx="${x}" cy="${7+i*5.7}" r="1.65" fill="#121727" stroke="#e9c78e" stroke-width=".95"/>`)).join('')}
        <path d="M9 8h6v7h6V8h6v7h6V8h6v7h4M10 27h6v24h7v8m9-14v8h10v9M11 45v13" stroke="currentColor" opacity=".8" stroke-width="1.4" fill="none"/>
        <rect x="11" y="18" width="31" height="29" rx="2" fill="#101825" stroke="#090f18" stroke-width="3"/>
        <rect x="11" y="15" width="31" height="29" rx="2" fill="url(#slate)" stroke="#97afbf" stroke-width="1.1"/>
        <path d="${paths[j?'signal':'shield']}" transform="translate(15 18) scale(.93)" stroke="currentColor" stroke-width="2.1" fill="none" stroke-linejoin="round"/>
        <rect x="23" y="49" width="8" height="8" rx="1" fill="#0b1020" stroke="#687993"/>
        ${[10,37].map(x=>`<rect x="${x}" y="59" width="6" height="7" fill="#122232" stroke="#afbbce"/><circle cx="${x+3}" cy="62.5" r="2" fill="#c6d3db"/>`).join('')}
        <rect x="19" y="62" width="14" height="12" rx="1.5" fill="url(#steel)" stroke="#bfd7e1"/>
        <path d="M20 74h12v5H20z" fill="#162435" stroke="#768fa1"/>
        <circle cx="14" cy="51" r="4" fill="currentColor" filter="url(#aura)"/><circle cx="14" cy="51" r="1.7" fill="#efffff"/>
      </g></g></g>`).join('')}
    <g id="platform">
      <path d="M-65 3 0-27 65 3v8L0 43-65 11z" fill="#162234" stroke="#476480"/>
      <path d="M-65 3 0-29 65 3 0 35z" fill="url(#slate)" stroke="#7c96b4"/>
      <path d="M-56 4 0-23 56 4 0 30z" fill="#162236" stroke="currentColor" stroke-opacity=".44"/>
      <path d="M17 31 52 14" stroke="currentColor" stroke-width="2"/>
    </g>
    <g id="artC"><use href="#platform" y="9"/>
      <path id="cloudface" d="M-32 15C-54 15-54-16-35-17C-34-49 10-56 19-28Q40-32 40-12C57-7 49 15 34 15Z" fill="#255497" stroke="#427fb8" transform="translate(0 6)"/>
      <path d="M-32 15C-54 15-54-16-35-17C-34-49 10-56 19-28Q40-32 40-12C57-7 49 15 34 15Z" fill="url(#sky)" stroke="#c5e1ff" stroke-width="1.6"/>
      <path d="M-2 5v-26m-10 10 10-10 10 10" fill="none" stroke="#e6f4ff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
    </g>
    <g id="artL">${[10,-7,-24].map(y=>`<g transform="translate(0 ${y}) scale(.83 .8)"><use href="#platform"/><path d="M-53 13l20 10m5 2 3 1m3 2 3 1" stroke="#a9bacc" stroke-width="2"/></g>`).join('')}</g>
    <g id="artPC">
      <ellipse rx="101" ry="72" fill="url(#halo)"/>
      <g transform="translate(-7 -8)">
        <path d="M-59 31V-35Q-59-42-52-42H52Q59-42 59-35V31Z" fill="#152235" stroke="#8faac5" stroke-width="2"/>
        <rect x="-53" y="-36" width="106" height="62" fill="#0c1928" rx="3"/>
        ${array(7,i=>`<path d="M${-43+14*i} -30v50" stroke="#1b3345"/>`)}
        ${array(4,i=>`<path d="M-48 ${-23+12*i}h96" stroke="#1b3345"/>`)}
        <path d="M-49 0h15l6-9 8 19 9-34 10 38L9-6l6 6h31" fill="none" stroke="#42efd0" stroke-width="2.5" stroke-linejoin="round"/>
        <path d="M-59 31H59l15 16v4q0 4-6 4H-68q-6 0-6-4v-4z" fill="#36536c" stroke="#7697b3"/>
        <path d="M-59 31H59l15 16H-74z" fill="url(#steel)"/>
        <path d="M-49 33H49l8 7H-57Z" fill="#33475f"/><path d="M-12 41H12l3 4H-15z" fill="#546d86"/>
        <path d="M48 51h11" stroke="currentColor" stroke-width="2"/>
      </g>
    </g>
  </defs>`
}
