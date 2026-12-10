// ==UserScript==
// @name         YouTube 재생목록 길이순 정렬 (개인용)
// @namespace    local.private.youtube.playlist.sorter
// @version      4.1.4
// @description  PC·모바일 웹 재생목록 및 재생 화면에서 길이순 정렬 및 복구
// @match        https://www.youtube.com/*
// @match        https://m.youtube.com/*
// @license      GPL-2.0-only
// @grant        none
// @run-at       document-idle
// @noframes
// @updateURL    https://raw.githubusercontent.com/jsoifjrhjw/userscripts/main/youtube-playlist-sorter.user.js
// @downloadURL  https://raw.githubusercontent.com/jsoifjrhjw/userscripts/main/youtube-playlist-sorter.user.js
// ==/UserScript==
// Original inspiration: KohGeek, SortYoutubePlaylistByDuration (GPL-2.0-only).
// This rewritten personal version is distributed under GPL-2.0-only.
(() => {
  'use strict';
  const HOST = 'private-yt-sorter-v4';
  const VERSION = '4.1.4';
  const previous = document.getElementById(HOST);
  if (previous) {
    const version = previous.getAttribute('data-sorter-version');
    if (version && version.localeCompare(VERSION, undefined, {numeric:true}) >= 0) return;
    // A stale instance may survive a same-document navigation or duplicate injection.
    // Never replace an instance with an enabled stop button (a sort may be in progress).
    const oldButtons = previous.shadowRoot?.querySelectorAll('button') || [];
    if (Array.from(oldButtons).some(b => b.textContent.trim() === '중단' && !b.disabled)) return;
    previous.remove();
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const id = () => {
    const params = new URLSearchParams(location.search);
    if (location.pathname === '/playlist' || (location.pathname === '/watch' && params.get('v'))) {
      return params.get('list');
    }
    return null;
  };
  const allowed = x => x && x !== 'LL' && !x.startsWith('RD');
  const cfg = k => window.ytcfg?.get?.(k) ?? window.ytcfg?.data_?.[k];
  let running = false, stop = false, active = null, changed = false, account = null;
  const same = (a,b) => a.length === b.length && a.every((v,i) => v === b[i]);
  const ids = rows => rows.map(x => x.key);
  const backupKey = p => `private-yt-sort-v4:${cfg('DELEGATED_SESSION_ID') || ''}:${cfg('SESSION_INDEX') ?? 0}:${p}`;
  const text = x => x?.simpleText ?? x?.runs?.map(r => r.text).join('') ?? '';
  function all(node, key) {
    const out = [], stack = [node];
    while (stack.length) {
      const x = stack.pop();
      if (!x || typeof x !== 'object') continue;
      if (Object.prototype.hasOwnProperty.call(x,key)) out.push(x[key]);
      const values = Object.values(x);
      for (let i=values.length-1;i>=0;i--) stack.push(values[i]);
    }
    return out;
  }
  function check() {
    if (stop || id() !== active || backupKey(active) !== account) throw new Error('작업 중단 또는 페이지/계정 이동');
  }
  function cookie(name) {
    return document.cookie.split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='))?.slice(name.length+1);
  }
  async function api(path, payload) {
    check();
    const context = cfg('INNERTUBE_CONTEXT');
    if (!context?.client) throw new Error('유튜브 설정을 읽지 못했습니다. 새로고침하세요.');
    const sid = cookie('SAPISID') || cookie('__Secure-3PAPISID') || cookie('__Secure-1PAPISID');
    if (!sid) throw new Error('로그인 인증 정보를 사용할 수 없습니다. 로그인 상태를 확인하세요.');
    const stamp = Math.floor(Date.now()/1000);
    const bytes = new TextEncoder().encode(`${stamp} ${sid} ${location.origin}`);
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-1',bytes)), x=>x.toString(16).padStart(2,'0')).join('');
    const headers = {'Content-Type':'application/json','Authorization':`SAPISIDHASH ${stamp}_${hash}`,'X-Origin':location.origin,'X-Goog-AuthUser':String(cfg('SESSION_INDEX') ?? 0)};
    const client = cfg('INNERTUBE_CONTEXT_CLIENT_NAME');
    if (client != null) headers['X-Youtube-Client-Name'] = String(client);
    if (context.client.clientVersion) headers['X-Youtube-Client-Version'] = context.client.clientVersion;
    if (cfg('DELEGATED_SESSION_ID')) headers['X-Goog-PageId'] = cfg('DELEGATED_SESSION_ID');
    if (context.client.visitorData) headers['X-Goog-Visitor-Id'] = context.client.visitorData;
    const url = new URL('/youtubei/v1/'+path, location.origin);
    if (cfg('INNERTUBE_API_KEY')) url.searchParams.set('key',cfg('INNERTUBE_API_KEY'));
    url.searchParams.set('prettyPrint','false');
    const controller = new AbortController();
    const timer = setTimeout(()=>controller.abort(),25000);
    try {
      check();
      const res = await fetch(url,{method:'POST',credentials:'same-origin',redirect:'error',headers,body:JSON.stringify({context,...payload}),signal:controller.signal});
      if (!res.ok) throw new Error(`유튜브 요청 실패 (HTTP ${res.status})`);
      const data = await res.json();
      if (data.error) throw new Error('유튜브가 요청을 거부했습니다.');
      return data;
    } finally { clearTimeout(timer); }
  }
  function seconds(r) {
    const n = Number(r.lengthSeconds);
    if (Number.isFinite(n) && n>0) return n;
    const s = text(r.lengthText).trim();
    if (!/^\d+(?::[0-5]\d){1,2}$/.test(s)) return null;
    return s.split(':').reduce((a,b)=>a*60+Number(b),0);
  }
  async function read(p, report=true) {
    const data = await api('browse',{browseId:'VL'+p});
    const lists = all(data,'playlistVideoListRenderer');
    if (lists.length!==1 || !Array.isArray(lists[0].contents)) throw new Error('재생목록 응답 형식을 확인할 수 없습니다. 변경하지 않습니다.');
    if (lists[0].isEditable === false) throw new Error('편집할 수 없는 재생목록입니다.');
    let chunk = lists[0].contents;
    const rows=[], seen=new Set(), tokens=new Set();
    for (let page=0;page<100;page++) {
      check();
      for (const r of all(chunk,'playlistVideoRenderer')) {
        const key = r.setVideoId || r.navigationEndpoint?.watchEndpoint?.playlistSetVideoId;
        if (!key || seen.has(key)) throw new Error('항목 식별자가 누락되거나 중복되었습니다. 정렬을 중단합니다.');
        seen.add(key); rows.push({key, sec:seconds(r), title:text(r.title)||'(제목 없음)'});
      }
      if (report) status(`${rows.length}개 불러옴`);
      const tails = all(chunk,'continuationItemRenderer');
      if (!tails.length) return rows;
      const next = [...new Set(tails.flatMap(x=>all(x,'continuationCommand').map(y=>y.token)).filter(Boolean))];
      if (next.length!==1 || tokens.has(next[0])) throw new Error('다음 페이지를 안전하게 확인할 수 없습니다.');
      tokens.add(next[0]);
      const more = await api('browse',{continuation:next[0]});
      const parts = [...all(more,'appendContinuationItemsAction'),...all(more,'reloadContinuationItemsCommand')].map(x=>x.continuationItems).filter(Array.isArray);
      if (!parts.length) throw new Error('다음 영상 목록 로딩 실패');
      chunk = parts.flat();
      if (!chunk.length) throw new Error('빈 페이지 응답');
      await sleep(150);
    }
    throw new Error('페이지 제한 초과. 변경하지 않습니다.');
  }
  function targetOrder(rows, descending, limit) {
    const prefix = rows.slice(0,limit).map((r,i)=>({...r,i}));
    prefix.sort((a,b)=>a.sec===null ? (b.sec===null?a.i-b.i:1) : b.sec===null?-1:((descending?b.sec-a.sec:a.sec-b.sec)||a.i-b.i));
    return ids(prefix).concat(ids(rows.slice(limit)));
  }
  // Only use moves with an explicit predecessor; no ambiguous move-to-top.
  function plan(before, target) {
    if (before.length!==target.length || new Set(before).size!==before.length || new Set(target).size!==target.length || !target.every(x=>before.includes(x))) throw new Error('정렬 대상 불일치');
    const sim=before.slice(), moves=[];
    for (let i=1;i<target.length;i++) {
      const item=target[i], prev=target[i-1], at=sim.indexOf(item);
      if (sim[at-1]===prev) continue;
      sim.splice(at,1); sim.splice(sim.indexOf(prev)+1,0,item);
      moves.push({action:'ACTION_MOVE_VIDEO_AFTER',setVideoId:item,movedSetVideoIdPredecessor:prev});
    }
    if (!same(sim,target)) throw new Error('정렬 시뮬레이션 실패');
    return moves;
  }
  const host=document.createElement('div'); host.id=HOST; host.setAttribute('data-sorter-version',VERSION); document.documentElement.append(host);
  const root=host.attachShadow({mode:'open'});
  function el(tag,txt,parent) {const e=document.createElement(tag); if(txt)e.textContent=txt; if(parent)parent.append(e); return e;}
  const style=el('style','',root);
  style.textContent=`:host{all:initial} section{position:fixed;z-index:2147483646;bottom:calc(72px + env(safe-area-inset-bottom,0px));right:12px;max-width:calc(100vw - 24px);font:14px system-ui,sans-serif;color:#f5f5f5;background:#202124;border:1px solid #555;border-radius:14px;padding:10px;box-sizing:border-box;box-shadow:0 4px 18px #0005} section[hidden],div[hidden]{display:none!important} button,select,input{font:inherit;color:inherit;background:#36373a;border:1px solid #777;border-radius:8px;padding:9px;box-sizing:border-box}button{cursor:pointer}button:disabled{opacity:.5;cursor:default} .line{display:flex;gap:6px;flex-wrap:wrap;margin-top:7px} #status{max-width:290px;overflow-wrap:anywhere;white-space:pre-wrap;margin-top:8px;font-size:12px} progress{width:100%;margin-top:8px} input{width:85px} @media(max-width:600px){section{bottom:calc(75px + env(safe-area-inset-bottom,0px));right:8px;max-width:calc(100vw - 16px)} button,select,input{font-size:14px;min-height:40px}}`;
  style.textContent += `
    section{opacity:1;transition:opacity 180ms ease}
    section.is-collapsed.is-idle{opacity:.5}
    section.is-collapsed{padding:0;border:0;background:transparent;box-shadow:none;border-radius:50%;width:58px;height:58px}
    #sorter-toggle{display:flex;align-items:center;justify-content:center;width:58px;height:58px;min-width:58px;min-height:58px;padding:0;border:1px solid #555;border-radius:50%;background:#202124;box-shadow:0 4px 18px #0005;touch-action:manipulation}
    #sorter-toggle svg{display:block;width:31px;height:23px;pointer-events:none}
    section{color-scheme:light;--sort-bg:#fff;--sort-fg:#161616;--sort-control:#f3f3f3;--sort-border:#c9c9c9;--sort-muted:#666;--sort-shadow:0 4px 18px #0003;color:var(--sort-fg);background:var(--sort-bg);border-color:var(--sort-border);box-shadow:var(--sort-shadow)}
    button,select,input{color:var(--sort-fg);background:var(--sort-control);border-color:var(--sort-border)}
    #sorter-toggle{background:var(--sort-bg);border-color:var(--sort-border);box-shadow:var(--sort-shadow)}
    #sorter-toggle:disabled{opacity:1;cursor:default}
    #sorter-toggle:focus-visible{outline:2px solid var(--sort-fg);outline-offset:2px}
    @media(prefers-color-scheme:dark){section{color-scheme:dark;--sort-bg:#161616;--sort-fg:#f5f5f5;--sort-control:#303030;--sort-border:#555;--sort-muted:#aaa;--sort-shadow:0 4px 18px #0006}}
    #sorter-version{color:var(--sort-muted);font:11px system-ui;text-align:right;margin-top:5px}
    @media(max-width:600px){section.is-collapsed{width:62px;height:62px}#sorter-toggle{width:62px;height:62px;min-width:62px;min-height:62px}}
    @media(prefers-reduced-motion:reduce){section{transition:none}}
  `;
  const panel=el('section','',root); panel.hidden=true;
  const toggle=el('button','',panel); toggle.id='sorter-toggle';toggle.type='button';
  toggle.setAttribute('aria-label','영상 길이 정렬 메뉴');toggle.title='영상 길이 정렬 v'+VERSION;
  toggle.style.setProperty('display','flex','important');
  toggle.style.setProperty('aspect-ratio','1 / 1','important');
  toggle.style.setProperty('border-radius','50%','important');
  toggle.style.setProperty('padding','0','important');
  toggle.style.setProperty('flex-shrink','0','important');
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg');svg.setAttribute('viewBox','0 0 32 24');svg.setAttribute('aria-hidden','true');
  const mark=document.createElementNS(ns,'rect');mark.setAttribute('width','32');mark.setAttribute('height','24');mark.setAttribute('rx','6');mark.setAttribute('fill','#ff0033');
  const triangle=document.createElementNS(ns,'path');triangle.setAttribute('d','M13 6.5 L23 12 L13 17.5 Z');triangle.setAttribute('fill','#fff');
  svg.setAttribute('width','31');svg.setAttribute('height','23');
  svg.style.setProperty('display','block','important');
  svg.append(mark,triangle);toggle.replaceChildren(svg);
  const body=el('div','',panel);body.id='sorter-controls';
  toggle.setAttribute('aria-controls',body.id);
  function setExpanded(open){
    if(running && !open)return;
    body.hidden=!open;panel.classList.toggle('is-collapsed',!open);
    toggle.setAttribute('aria-expanded',String(open));
    toggle.setAttribute('aria-label',open?'영상 길이 정렬 메뉴 닫기':'영상 길이 정렬 메뉴 열기');
    wake();
  }
  let idleTimer=0;
  function clearIdle(){clearTimeout(idleTimer);idleTimer=0;}
  function canFade(){return !panel.hidden && body.hidden && !running;}
  function wake(){
    clearIdle();panel.classList.remove('is-idle');
    if(canFade())idleTimer=setTimeout(()=>{idleTimer=0;if(canFade())panel.classList.add('is-idle');},5000);
  }
  for(const event of ['pointerdown','click','keydown','input','change'])panel.addEventListener(event,wake);
  setExpanded(false);
  toggle.onclick=()=>setExpanded(body.hidden);
  const line1=el('div','',body); line1.className='line';
  const direction=el('select','',line1);
  for(const [v,t] of [['asc','짧은 영상부터'],['desc','긴 영상부터']]){const o=el('option',t,direction);o.value=v;}
  const scope=el('select','',line1);
  for(const [v,t] of [['all','전체 영상'],['prefix','앞 N개만']]){const o=el('option',t,scope);o.value=v;}
  const count=el('input','',line1); count.type='number';count.min='1';count.max='5000';count.value='100';count.hidden=true;count.setAttribute('aria-label','정렬할 영상 수');
  scope.onchange=()=>count.hidden=scope.value!=='prefix';
  const line2=el('div','',body);line2.className='line';
  const start=el('button','정렬 시작',line2), cancel=el('button','중단',line2), undo=el('button','원래 순서 복구',line2);
  const progress=el('progress','',body);progress.max=1;progress.value=0;
  const msg=el('div','준비 완료',body);msg.id='status';msg.setAttribute('aria-live','polite');
  const versionLabel=el('div','v'+VERSION,body);versionLabel.id='sorter-version';
  function status(s){msg.textContent=s;}
  function controls(){start.disabled=undo.disabled=direction.disabled=scope.disabled=count.disabled=toggle.disabled=running;cancel.disabled=!running;wake();}
  cancel.onclick=()=>{stop=true;status('중단 요청됨. 진행 중인 요청은 완료될 수 있습니다.');};
  async function run(restore) {
    if(running || !allowed(id()))return;
    active=id(); account=backupKey(active); running=true;stop=false;changed=false;controls();progress.value=0;
    const p=active;
    let completed=false;
    try {
      const rows=await read(p);check();const before=ids(rows);
      if(!rows.length){status('재생목록이 비어 있습니다.');return;}
      let desired;
      if(restore){
        const saved=JSON.parse(localStorage.getItem(backupKey(p))||'null');
        if(!Array.isArray(saved?.order))throw new Error('이 브라우저에 저장된 복구 기록이 없습니다.');
        desired=saved.order;
      }else{
        const n=scope.value==='all'?rows.length:Number(count.value);
        if(!Number.isInteger(n)||n<1)throw new Error('영상 수는 1 이상의 정수여야 합니다.');
        desired=targetOrder(rows,direction.value==='desc',Math.min(n,rows.length));
      }
      const moves=plan(before,desired);
      if(!moves.length){status('이미 원하는 순서입니다.');progress.value=1;completed=true;return;}
      const map=new Map(rows.map(r=>[r.key,r]));
      const preview=desired.slice(0,5).map((k,i)=>`${i+1}. ${map.get(k).title}`).join('\n');
      if(!confirm(`${restore?'원래 순서 복구':'길이순 정렬'}\n총 ${rows.length}개 / 이동 ${moves.length}회\n\n${preview}\n\n계정에 저장된 순서를 실제로 변경합니다. 진행하시겠습니까?`)){status('취소됨');return;}
      check();
      const fresh=ids(await read(p,false));
      if(!same(fresh,before))throw new Error('재생목록이 변경되었습니다. 다시 실행하세요.');
      if(!restore)localStorage.setItem(backupKey(p),JSON.stringify({order:before,time:Date.now()}));
      for(let i=0;i<moves.length;i++){
        check();changed=true;
        const result=await api('browse/edit_playlist',{playlistId:p,actions:[moves[i]]});
        if(result.status && !['STATUS_SUCCEEDED','SUCCEEDED','SUCCESS'].includes(result.status))throw new Error('서버가 순서 변경을 승인하지 않았습니다.');
        progress.value=(i+1)/moves.length;status(`순서 변경 ${i+1}/${moves.length}`);
        await sleep(450);
        if(i===0 && moves.length>1){
          const expected=before.slice(), m=moves[0];
          expected.splice(expected.indexOf(m.setVideoId),1);
          expected.splice(expected.indexOf(m.movedSetVideoIdPredecessor)+1,0,m.setVideoId);
          let observed=ids(await read(p,false));
          if(!same(observed,expected)){await sleep(1500);observed=ids(await read(p,false));}
          if(!same(observed,expected))throw new Error('첫 이동 결과가 예상과 다릅니다. 추가 변경을 중단합니다.');
        }
      }
      check();status('서버 저장 결과 확인 중…');
      let actual=ids(await read(p,false));
      if(!same(actual,desired)){await sleep(1500);actual=ids(await read(p,false));}
      if(!same(actual,desired))throw new Error('서버 순서가 예상과 다릅니다. 새로고침 후 확인하세요.');
      status(location.pathname === '/watch' ? '완료! 저장된 재생목록 순서가 변경되었습니다. 재생 패널의 순서는 새로고침 후 확인하세요.' : '완료! 새로고침하면 변경된 순서가 표시됩니다.');progress.value=1;completed=true;
    }catch(e){status(`${e.name==='AbortError'?'요청 시간 초과':e.message}${changed?'\n일부 변경이 저장되었을 수 있습니다. 새로고침 후 확인하거나 복구하세요.':''}`);}
    finally{running=false;stop=false;active=null;controls();if(completed)setExpanded(false);sync();}
  }
  start.onclick=()=>run(false);undo.onclick=()=>run(true);controls();
  let last=null;
  function isFullscreen(){
    if(document.fullscreenElement||document.webkitFullscreenElement||document.webkitCurrentFullScreenElement)return true;
    if(document.querySelector('#movie_player.ytp-fullscreen, .html5-video-player.ytp-fullscreen, ytd-watch-flexy[fullscreen]:not([fullscreen="false"]), body[faux-fullscreen="true"]'))return true;
    return Array.from(document.querySelectorAll('video')).some(v=>v.webkitDisplayingFullscreen===true||v.webkitPresentationMode==='fullscreen');
  }
  function sync(){
    if(!host.isConnected){stop=true;clearIdle();return;}
    const p=id();if(running&&p!==active)stop=true;
    const changedPage=p!==last&&!running;
    if(changedPage){last=p;setExpanded(false);}
    const hidden=!allowed(p)||isFullscreen();
    const wasHidden=panel.hidden;
    if(hidden!==wasHidden)panel.hidden=hidden;
    if(hidden){clearIdle();panel.classList.remove('is-idle');}
    else if(wasHidden||changedPage)wake();
  }
  for(const event of ['fullscreenchange','webkitfullscreenchange','webkitbeginfullscreen','webkitendfullscreen','webkitpresentationmodechanged'])document.addEventListener(event,sync,true);
  window.addEventListener('popstate',sync);document.addEventListener('yt-navigate-finish',sync);setInterval(sync,700);sync();
})();
