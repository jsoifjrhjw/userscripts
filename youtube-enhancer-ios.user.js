// ==UserScript==
// @name         유튜브 인핸서 ios
// @namespace    https://github.com/jsoifjrhjw
// @version      1.0.0
// @description  유튜브 인핸서 5.0.1의 사파리(iOS Userscripts 확장) 버전. 재생목록 길이순 정렬, 검색 키워드 필터, 나중에 볼 동영상 버튼, 쇼츠 자동 스크롤
// @match        *://www.google.com/search*
// @match        *://www.google.co.kr/search*
// @match        *://www.google.com/
// @match        *://www.google.co.kr/
// @match        *://www.youtube.com/*
// @match        *://m.youtube.com/*
// @license      GPL-2.0-only
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.xmlHttpRequest
// @grant        GM_xmlhttpRequest
// @connect      www.youtube.com
// @inject-into  content
// @run-at       document-idle
// @noframes
// @updateURL    https://raw.githubusercontent.com/jsoifjrhjw/userscripts/main/youtube-enhancer-ios.user.js
// @downloadURL  https://raw.githubusercontent.com/jsoifjrhjw/userscripts/main/youtube-enhancer-ios.user.js
// ==/UserScript==
// 사파리 Userscripts 확장에는 동기 GM_getValue/GM_setValue와 unsafeWindow가 없고
// 비동기 GM.* API만 있으며, GM API를 쓰면 content 영역에서 실행돼 페이지의
// window.ytcfg를 직접 읽을 수 없다. 그래서 키워드 저장은 GM.getValue/GM.setValue로,
// 유튜브 설정은 페이지 안 script 태그에 적힌 ytcfg.set(...) 내용을 읽어서 쓴다.
// 재생목록 길이순 정렬 부분의 원형: KohGeek, SortYoutubePlaylistByDuration (GPL-2.0-only).


// ================= 사파리 공통 부분 =================
// 중복 주입돼도 다시 선언되지 않게 var와 window 보관함을 쓴다.
var __yteSafari = window.__yteSafariIos || (window.__yteSafariIos = (() => {
  'use strict';
  let cache = null;

  // text[start]의 여는 괄호와 짝이 맞는 닫는 괄호까지 잘라낸다 (문자열 안 괄호 무시)
  function extractBalanced(text, start) {
    let depth = 0, quote = '', escaped = false;
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === quote) quote = '';
        continue;
      }
      if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
      if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') {
        depth--;
        if (depth === 0) return text.slice(start, i + 1);
      }
    }
    return null;
  }

  // 페이지 script 태그 안의 ytcfg.set({...}) / ytcfg.set('키', 값)을 읽는다
  function parseYtcfgFromDom() {
    const out = {};
    for (const script of document.scripts) {
      const t = script.textContent || '';
      if (!t.includes('ytcfg')) continue;
      let idx = 0;
      while (true) {
        const at = t.indexOf('ytcfg.set(', idx);
        if (at < 0) break;
        let i = at + 'ytcfg.set('.length;
        while (i < t.length && /\s/.test(t[i])) i++;
        if (t[i] === '{') {
          const raw = extractBalanced(t, i);
          if (raw) { try { Object.assign(out, JSON.parse(raw)); } catch (e) { /* 아래 개별 추출로 보완 */ } }
          idx = i + (raw ? raw.length : 1);
        } else if (t[i] === '"' || t[i] === "'") {
          const m = t.slice(i).match(/^(['"])((?:\\.|(?!\1).)*)\1\s*,\s*/);
          if (!m) { idx = i + 1; continue; }
          const key = m[2];
          const j = i + m[0].length;
          if (t[j] === '{' || t[j] === '[') {
            const raw = extractBalanced(t, j);
            if (raw) { try { out[key] = JSON.parse(raw); } catch (e) { /* 무시 */ } }
            idx = j + (raw ? raw.length : 1);
          } else {
            const vm = t.slice(j).match(/^(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|(-?\d+(?:\.\d+)?)|(true|false|null))/);
            if (vm) {
              out[key] = vm[1] !== undefined ? vm[1]
                : vm[2] !== undefined ? vm[2]
                : vm[3] !== undefined ? Number(vm[3])
                : vm[4] === 'true' ? true : vm[4] === 'false' ? false : null;
            }
            idx = j + 1;
          }
        } else {
          idx = i + 1;
        }
      }
      // 객체 통째로 못 읽은 경우를 위한 개별 키 보완
      const primitives = [
        'INNERTUBE_API_KEY', 'DELEGATED_SESSION_ID', 'VISITOR_DATA',
      ];
      for (const key of primitives) {
        if (out[key] === undefined) {
          const m = t.match(new RegExp('["\']' + key + '["\']\\s*:\\s*["\']([^"\']+)["\']'));
          if (m) out[key] = m[1];
        }
      }
      for (const key of ['SESSION_INDEX', 'INNERTUBE_CONTEXT_CLIENT_NAME']) {
        if (out[key] === undefined) {
          const m = t.match(new RegExp('["\']' + key + '["\']\\s*:\\s*(-?\\d+)'));
          if (m) out[key] = Number(m[1]);
        }
      }
      if (out.LOGGED_IN === undefined) {
        const m = t.match(/["']LOGGED_IN["']\s*:\s*(true|false)/);
        if (m) out.LOGGED_IN = m[1] === 'true';
      }
      if (out.INNERTUBE_CONTEXT === undefined) {
        const at = t.search(/["']INNERTUBE_CONTEXT["']\s*:\s*\{/);
        if (at >= 0) {
          const raw = extractBalanced(t, t.indexOf('{', at));
          if (raw) { try { out.INNERTUBE_CONTEXT = JSON.parse(raw); } catch (e) { /* 무시 */ } }
        }
      }
    }
    return out;
  }

  // 페이지 영역에서 돌면 window.ytcfg를, content 영역이면 DOM에서 읽은 값을 쓴다.
  // 계정 인덱스(SESSION_INDEX)는 페이지 값을 그대로 쓰며 0으로 고정하지 않는다.
  function cfg(key) {
    try {
      const y = window.ytcfg;
      const v = y && y.get ? y.get(key) : (y && y.data_ ? y.data_[key] : undefined);
      if (v !== undefined) return v;
    } catch (e) { /* DOM 추출로 넘어간다 */ }
    if (!cache || cache.INNERTUBE_CONTEXT === undefined || cache.INNERTUBE_API_KEY === undefined) {
      const parsed = parseYtcfgFromDom();
      if (Object.keys(parsed).length) cache = Object.assign({}, cache || {}, parsed);
    }
    return cache ? cache[key] : undefined;
  }

  async function getValue(key, fallback) {
    try {
      if (typeof GM !== 'undefined' && GM && GM.getValue) return await GM.getValue(key, fallback);
    } catch (e) { /* 아래 경로로 넘어간다 */ }
    try {
      if (typeof GM_getValue !== 'undefined') return GM_getValue(key, fallback);
    } catch (e) { /* 아래 경로로 넘어간다 */ }
    try {
      const v = localStorage.getItem('yte-ios:' + key);
      return v === null ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }

  function setValue(key, value) {
    try {
      if (typeof GM !== 'undefined' && GM && GM.setValue) {
        const p = GM.setValue(key, value);
        if (p && p.catch) p.catch(() => {});
        return;
      }
    } catch (e) { /* 아래 경로로 넘어간다 */ }
    try {
      if (typeof GM_setValue !== 'undefined') { GM_setValue(key, value); return; }
    } catch (e) { /* 아래 경로로 넘어간다 */ }
    try { localStorage.setItem('yte-ios:' + key, String(value)); } catch (e) { /* 무시 */ }
  }

  function xmlHttpRequest(details) {
    if (typeof GM !== 'undefined' && GM && GM.xmlHttpRequest) return GM.xmlHttpRequest(details);
    if (typeof GM_xmlhttpRequest !== 'undefined') return GM_xmlhttpRequest(details);
    // GM API가 없는 환경에서의 마지막 수단 (oEmbed는 CORS를 허용한다)
    fetch(details.url, { method: details.method || 'GET', headers: details.headers, body: details.data })
      .then(async (r) => { if (details.onload) details.onload({ status: r.status, responseText: await r.text() }); })
      .catch((e) => { if (details.onerror) details.onerror(e); });
    return { abort() {} };
  }

  return { cfg, getValue, setValue, xmlHttpRequest };
})());

// ================= 재생목록 길이순 정렬 =================
// Original inspiration: KohGeek, SortYoutubePlaylistByDuration (GPL-2.0-only).
// This rewritten personal version is distributed under GPL-2.0-only.
(() => {
  'use strict';
  const HOST = 'private-yt-sorter-v4';
  const VERSION = '4.1.6';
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
  const cfg = k => __yteSafari.cfg(k);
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
  style.textContent=`:host{all:initial} section{position:fixed;z-index:2147483646;bottom:calc(72px + env(safe-area-inset-bottom,0px));right:12px;max-width:calc(100vw - 24px);font:14px system-ui,sans-serif;color:#f5f5f5;background:#202124;border:1px solid #555;border-radius:14px;padding:10px;box-sizing:border-box;box-shadow:0 4px 18px #0005} section[hidden],div[hidden]{display:none!important} button,select,input{font:inherit;color:inherit;background:#36373a;border:1px solid #777;border-radius:8px;padding:9px;box-sizing:border-box}button{cursor:pointer}button:disabled{opacity:.5;cursor:default} .line{display:flex;gap:6px;flex-wrap:wrap;margin-top:7px} #status{max-width:290px;overflow-wrap:anywhere;white-space:pre-wrap;margin-top:8px;font-size:12px} progress{width:100%;margin-top:8px} input{width:85px} @media(max-width:600px){section{bottom:calc(75px + env(safe-area-inset-bottom,0px));right:8px;max-width:calc(100vw - 16px)} button,select,input{font-size:16px;min-height:40px}}`;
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
    finally{running=false;stop=false;active=null;controls();if(completed)setExpanded(false);sync();if(completed&&changed){status('완료! 새로고침합니다…');setTimeout(()=>location.reload(),800);}}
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

// ================= 검색 키워드 필터 =================
(function () {
  'use strict';

  const STORE_KEY = 'blockedKeywords';

  function saveKeywords(list) {
    __yteSafari.setValue(STORE_KEY, JSON.stringify(list));
  }

  // 사파리 GM.getValue는 비동기라, 불러온 뒤에 다시 검사한다
  let keywords = [];
  __yteSafari.getValue(STORE_KEY, '[]').then((raw) => {
    try {
      const list = typeof raw === 'string' ? JSON.parse(raw) : raw;
      keywords = Array.isArray(list) ? list.filter((k) => typeof k === 'string' && k.trim()) : [];
    } catch (e) {
      keywords = [];
    }
    restoreHidden();
    rescan();
  });

  // ---------- 왼쪽 버튼과 패널 ----------
  function buildUI() {
    if (document.getElementById('kw-filter-btn')) return;

    const btn = document.createElement('button');
    btn.id = 'kw-filter-btn';
    btn.textContent = '키워드 필터';
    btn.style.cssText = [
      'position:fixed',
      'left:0',
      'top:50%',
      'transform:translateY(-50%)',
      'z-index:2147483647',
      'background:#202124',
      'color:#fff',
      'border:1px solid #5f6368',
      'border-left:none',
      'border-radius:0 8px 8px 0',
      'padding:10px 8px',
      'font-size:13px',
      'cursor:pointer',
      '-webkit-writing-mode:vertical-rl',
      'writing-mode:vertical-rl',
      'touch-action:manipulation',
      'letter-spacing:2px',
    ].join(';');

    const panel = document.createElement('div');
    panel.id = 'kw-filter-panel';
    panel.style.cssText = [
      'position:fixed',
      'left:36px',
      'top:50%',
      'transform:translateY(-50%)',
      'z-index:2147483647',
      'background:#fff',
      'color:#202124',
      'border:1px solid #dadce0',
      'border-radius:12px',
      'box-shadow:0 4px 24px rgba(0,0,0,.25)',
      'padding:16px',
      'width:min(280px,calc(100vw - 52px))',
      'font-size:14px',
      'font-family:sans-serif',
      'display:none',
    ].join(';');

    // 유튜브는 Trusted Types 정책 때문에 innerHTML이 막히므로 DOM으로 직접 만든다
    const title = document.createElement('div');
    title.textContent = '검색 키워드 필터';
    title.style.cssText = 'font-weight:bold;margin-bottom:10px;';
    panel.appendChild(title);

    const inputRow = document.createElement('div');
    inputRow.style.cssText = 'display:flex;gap:6px;margin-bottom:10px;';
    const inputEl0 = document.createElement('input');
    inputEl0.id = 'kw-input';
    inputEl0.type = 'text';
    inputEl0.placeholder = '제외할 키워드';
    inputEl0.style.cssText = 'flex:1;min-width:0;padding:7px 9px;border:1px solid #dadce0;border-radius:8px;font-size:16px;';
    const addBtn = document.createElement('button');
    addBtn.id = 'kw-add';
    addBtn.textContent = '등록';
    addBtn.style.cssText = 'padding:7px 12px;border:none;border-radius:8px;background:#1a73e8;color:#fff;cursor:pointer;';
    inputRow.appendChild(inputEl0);
    inputRow.appendChild(addBtn);
    panel.appendChild(inputRow);

    const listDiv = document.createElement('div');
    listDiv.id = 'kw-list';
    listDiv.style.cssText = 'max-height:300px;overflow-y:auto;';
    panel.appendChild(listDiv);

    const note = document.createElement('div');
    note.textContent = '키워드가 제목·작성자·채널명·본문에 들어간 결과를 숨깁니다. @를 붙이면 채널명 전용 차단입니다.';
    note.style.cssText = 'margin-top:10px;color:#5f6368;font-size:12px;';
    panel.appendChild(note);

    document.body.appendChild(btn);
    document.body.appendChild(panel);

    // 5초 동안 클릭이 없으면 반투명, 마우스를 올리거나 클릭하면 원래대로
    btn.style.transition = 'opacity .4s';
    let fadeTimer = null;
    function armFade() {
      btn.style.opacity = '1';
      clearTimeout(fadeTimer);
      fadeTimer = setTimeout(() => {
        if (panel.style.display === 'none') btn.style.opacity = '0.35';
      }, 5000);
    }
    btn.addEventListener('mouseenter', armFade);
    btn.addEventListener('click', armFade);
    armFade();

    const listEl = panel.querySelector('#kw-list');
    const inputEl = panel.querySelector('#kw-input');

    function renderList() {
      if (!keywords.length) {
        listEl.textContent = '';
        const empty = document.createElement('div');
        empty.textContent = '등록된 키워드가 없습니다.';
        empty.style.color = '#5f6368';
        listEl.appendChild(empty);
        return;
      }
      listEl.textContent = '';
      keywords.forEach((k, i) => {
        const row = document.createElement('div');
        row.style.cssText =
          'display:flex;justify-content:space-between;align-items:center;padding:6px 2px;border-bottom:1px solid #f1f3f4;';
        const label = document.createElement('span');
        label.textContent = k;
        const del = document.createElement('button');
        del.textContent = '삭제';
        del.style.cssText =
          'border:none;background:none;color:#d93025;cursor:pointer;font-size:13px;';
        del.addEventListener('click', () => {
          keywords = keywords.filter((_, idx) => idx !== i);
          saveKeywords(keywords);
          renderList();
          restoreHidden();
          rescan();
        });
        row.appendChild(label);
        row.appendChild(del);
        listEl.appendChild(row);
      });
    }

    function addFromInput() {
      const added = inputEl.value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .filter((k) => !keywords.some((old) => old.toLowerCase() === k.toLowerCase()));
      if (!added.length) return;
      keywords = keywords.concat(added);
      saveKeywords(keywords);
      restoreHidden();
      inputEl.value = '';
      renderList();
      rescan();
    }

    panel.querySelector('#kw-add').addEventListener('click', addFromInput);
    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') addFromInput();
      e.stopPropagation();
    });

    btn.addEventListener('click', () => {
      const open = panel.style.display !== 'none';
      panel.style.display = open ? 'none' : 'block';
      if (!open) {
        renderList();
        inputEl.focus();
      }
    });

    document.addEventListener('click', (e) => {
      if (panel.style.display === 'none') return;
      if (!panel.contains(e.target) && e.target !== btn) panel.style.display = 'none';
    });
  }

  // ---------- 필터링 ----------
  // @로 시작하는 키워드는 채널명·작성자 전용 차단, 나머지는 전체 텍스트 차단
  function plainKeywords() {
    return keywords.filter((k) => !k.startsWith('@'));
  }
  function channelKeywords() {
    return keywords.filter((k) => k.startsWith('@')).map((k) => k.slice(1).trim()).filter(Boolean);
  }
  function matches(text) {
    const list = plainKeywords();
    if (!list.length || !text) return false;
    const lower = text.toLowerCase();
    return list.some((k) => lower.includes(k.toLowerCase()));
  }
  function matchesChannel(name) {
    const list = channelKeywords();
    if (!list.length || !name) return false;
    const lower = name.toLowerCase().replace(/^@/, '');
    return list.some((k) => lower.includes(k.toLowerCase().replace(/^@/, '')));
  }

  function hide(el) {
    if (el.dataset.kwHidden) return;
    el.dataset.kwHidden = '1';
    // 그리드 빈 칸이 남지 않게 항목을 맨 뒤로 보내고 숨긴다
    if (el.parentElement) el.parentElement.appendChild(el);
    el.style.setProperty('display', 'none', 'important');
  }

  function restoreHidden() {
    // 제거된 항목은 새로고침해야 돌아온다
    // 키워드가 바뀌면 쇼츠 작성자 확인도 다시 한다
    document.querySelectorAll('[data-kw-checked]').forEach((el) => {
      delete el.dataset.kwChecked;
    });
  }

  function scanGoogle() {
    const blocks = document.querySelectorAll(
      '#search .g, #search .MjjYud, #rso > div, .hlcw0c, .uEierd'
    );
    blocks.forEach((block) => {
      if (block.dataset.kwHidden) return;
      if (matches(block.innerText || block.textContent || '')) {
        hide(block);
        return;
      }
      const authorEl = block.querySelector('cite, .VuuXrf, .byline, [data-attrid="kc:/people/person:full name"]');
      if (authorEl && matchesChannel(authorEl.textContent || '')) hide(block);
    });
  }

  function blockText(block) {
    let text = block.innerText || block.textContent || '';
    // 쇼츠 항목은 제목이 aria-label/title 속성에만 있는 경우가 있다
    block.querySelectorAll('[aria-label], [title]').forEach((el) => {
      text += ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '');
    });
    return text;
  }

  function scanYouTube() {
    // 쇼츠 선반 제목이 "○○의 최신 Shorts 동영상" 형태라 선반째 검사한다
    document.querySelectorAll('ytd-reel-shelf-renderer, ytd-shelf-renderer, ytm-reel-shelf-renderer').forEach((shelf) => {
      if (shelf.dataset.kwHidden) return;
      const titleEl = shelf.querySelector('#title, h2, yt-formatted-string#title');
      const title = titleEl ? titleEl.textContent || '' : '';
      if (matches(title) || matchesChannel(title)) hide(shelf);
    });

    const blocks = document.querySelectorAll(
      'ytd-video-renderer, ytd-channel-renderer, ytd-playlist-renderer, ytd-radio-renderer, ytd-reel-item-renderer, ytd-shelf-renderer, ytd-rich-item-renderer, ytd-compact-video-renderer, ytd-grid-video-renderer, ytd-reel-shelf-renderer yt-lockup-view-model, ytd-reel-shelf-renderer ytd-reel-item-renderer, ' +
      'ytm-video-with-context-renderer, ytm-compact-video-renderer, ytm-rich-item-renderer, ytm-reel-item-renderer, ytm-shorts-lockup-view-model, ytm-channel-renderer, ytm-playlist-renderer'
    );
    blocks.forEach((block) => {
      if (block.dataset.kwHidden) return;
      if (matches(blockText(block))) {
        hide(block);
        return;
      }
      const channelEl = block.querySelector(
        '#channel-name, ytd-channel-name, .ytd-channel-name, [id="channel-name"] a, yt-formatted-string.ytd-channel-name, .ytm-channel-name, [class*="channel-name"]'
      );
      if (channelEl && matchesChannel(channelEl.textContent || '')) {
        hide(block);
        return;
      }
      checkShortsAuthor(block);
    });
    scanShortsLinks();
  }

  // 태그 선택자와 무관하게 쇼츠 링크를 직접 찾아 항목을 검사한다
  function scanShortsLinks() {
    const seen = new Set();
    document.querySelectorAll('a[href*="/shorts/"]').forEach((link) => {
      const m = link.getAttribute('href').match(/\/shorts\/([\w-]+)/);
      if (!m || seen.has(m[1])) return;
      seen.add(m[1]);
      // 항목 하나에는 썸네일·제목 링크가 둘 있어, 서로 다른 영상 수가 1개인
      // 가장 큰 조상이 항목 전체(썸네일+제목)다
      const videoCount = (el) => {
        const ids = new Set();
        el.querySelectorAll('a[href*="/shorts/"]').forEach((a) => {
          const mm = a.getAttribute('href').match(/\/shorts\/([\w-]+)/);
          if (mm) ids.add(mm[1]);
        });
        return ids.size;
      };
      let block = link;
      while (block.parentElement && block.parentElement !== document.body &&
             block.parentElement !== document.documentElement &&
             videoCount(block.parentElement) === 1) {
        block = block.parentElement;
      }
      if (block.dataset && block.dataset.kwHidden) return;
      if (matches(blockText(block))) {
        hide(block);
        return;
      }
      checkShortsAuthor(block);
    });
  }

  // 쇼츠 항목은 채널명이 DOM에 없는 경우가 많아 oEmbed로 작성자를 확인한다
  const authorCache = {};
  function checkShortsAuthor(block) {
    if ((!plainKeywords().length && !channelKeywords().length) || block.dataset.kwChecked) return;
    const link = block.tagName === 'A' ? block : block.querySelector('a[href*="/shorts/"]');
    if (!link) return;
    const m = link.getAttribute('href').match(/\/shorts\/([\w-]+)/);
    if (!m) return;
    const videoId = m[1];
    block.dataset.kwChecked = '1';
    const apply = (info) => {
      if (!info) return;
      const sep = info.indexOf('\n');
      const author = sep >= 0 ? info.slice(0, sep) : info;
      if (matches(info) || matchesChannel(author)) hide(block);
    };
    if (authorCache[videoId] !== undefined) {
      apply(authorCache[videoId]);
      return;
    }
    // 페이지 fetch는 유튜브 CSP에 막힐 수 있어 GM.xmlHttpRequest로 조회한다
    __yteSafari.xmlHttpRequest({
      method: 'GET',
      url: 'https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=' + videoId + '&format=json',
      onload: (res) => {
        let info = '';
        try {
          const data = JSON.parse(res.responseText);
          info = (data.author_name || '') + '\n' + (data.title || '');
        } catch (e) {}
        authorCache[videoId] = info;
        apply(info);
      },
      onerror: () => {
        authorCache[videoId] = '';
      },
    });
  }

  const isYouTube = location.hostname.includes('youtube.com');
  const scan = isYouTube ? scanYouTube : scanGoogle;

  function onTargetPage() {
    if (!isYouTube) return true;
    const path = location.pathname;
    return path === '/' || path.startsWith('/results') || path.startsWith('/watch');
  }

  let timer = null;
  function rescan() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      buildUI();
      const btn = document.getElementById('kw-filter-btn');
      const panel = document.getElementById('kw-filter-panel');
      const show = onTargetPage();
      if (btn) btn.style.display = show ? '' : 'none';
      if (panel && !show) panel.style.display = 'none';
      if (show) scan();
    }, 150);
  }

  buildUI();
  scan();

  const observer = new MutationObserver(rescan);
  observer.observe(document.body, { childList: true, subtree: true });

  if (isYouTube) {
    let lastUrl = location.href;
    setInterval(() => {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        restoreHidden();
      }
      rescan();
    }, 500);
  }
})();

// ================= 나중에 볼 동영상 버튼 =================
(() => {
  'use strict';

  const STORAGE_KEY = 'yt-wl-button-saved-videos';
  const BUTTON_CLASS = 'yt-wl-button';

  // ---------- 저장 상태 (이 스크립트로 저장한 것만 기록) ----------
  const loadSaved = () => {
    try {
      return new Set(JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]'));
    } catch {
      return new Set();
    }
  };
  const saved = loadSaved();
  const persist = () => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify([...saved]));
    } catch { /* 무시 */ }
  };

  // ---------- 유튜브 내부 API ----------
  const getCookie = (name) => {
    const match = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    return match ? decodeURIComponent(match[1]) : null;
  };

  const sha1 = async (text) => {
    const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  };

  const authHeader = async () => {
    const sapisid = getCookie('SAPISID') || getCookie('__Secure-3PAPISID');
    if (!sapisid) return null;
    const timestamp = Math.floor(Date.now() / 1000);
    const hash = await sha1(`${timestamp} ${sapisid} ${location.origin}`);
    return `SAPISIDHASH ${timestamp}_${hash}`;
  };


  const innertube = async (endpoint, body) => {
    const apiKey = __yteSafari.cfg('INNERTUBE_API_KEY');
    const context = __yteSafari.cfg('INNERTUBE_CONTEXT');
    if (!apiKey || !context) throw new Error('INNERTUBE 설정을 찾을 수 없음');
    const auth = await authHeader();
    if (!auth) throw new Error('로그인 쿠키를 찾을 수 없음');
    // 여러 구글 계정에 로그인돼 있으면 AuthUser가 계정을 가른다. 0으로 고정하면
    // 다른 계정의 '나중에 볼 동영상'을 읽고 쓰게 되므로 페이지의 세션 인덱스를 쓴다.
    const sessionIndex = __yteSafari.cfg('SESSION_INDEX');
    const visitorData = __yteSafari.cfg('VISITOR_DATA') || context.client?.visitorData;
    const clientNameId = __yteSafari.cfg('INNERTUBE_CONTEXT_CLIENT_NAME')
      || (context.client?.clientName === 'MWEB' ? '2' : '1');
    const headers = {
      'Content-Type': 'application/json',
      'Authorization': auth,
      'X-Origin': location.origin,
      'X-Goog-AuthUser': String(sessionIndex ?? '0'),
      'X-Youtube-Client-Name': String(clientNameId),
      'X-Youtube-Client-Version': context.client?.clientVersion || '',
    };
    if (visitorData) headers['X-Goog-Visitor-Id'] = visitorData;
    const pageId = __yteSafari.cfg('DELEGATED_SESSION_ID');
    if (pageId) headers['X-Goog-PageId'] = pageId;
    if (__yteSafari.cfg('LOGGED_IN')) headers['X-Youtube-Bootstrap-Logged-In'] = 'true';
    if (!innertube._logged) {
      innertube._logged = true;
      console.log('[YT WL Button] 요청 계정 인덱스:', headers['X-Goog-AuthUser'],
        '클라이언트:', context.client?.clientName, clientNameId);
    }
    const res = await fetch(`${location.origin}/youtubei/v1/${endpoint}?key=${apiKey}&prettyPrint=false`, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({ context, ...body }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`요청 실패: ${res.status} ${detail.slice(0, 300)}`);
    }
    return res.json();
  };

  // 이미 '나중에 볼 동영상'에 들어 있는 영상들을 읽어와 체크 표시에 반영
  const collectVideoIds = (node, out, continuations) => {
    if (!node || typeof node !== 'object') return;
    if (node.playlistVideoRenderer?.videoId) out.add(node.playlistVideoRenderer.videoId);
    // 2026년 새 구조: lockupViewModel.contentId
    if (node.lockupViewModel?.contentId && /^[\w-]{11}$/.test(node.lockupViewModel.contentId)) {
      out.add(node.lockupViewModel.contentId);
    }
    if (node.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token) {
      continuations.push(node.continuationItemRenderer.continuationEndpoint.continuationCommand.token);
    }
    const vmToken = node.continuationItemViewModel?.continuationCommand?.innertubeCommand?.continuationCommand?.token;
    if (vmToken) continuations.push(vmToken);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach((v) => collectVideoIds(v, out, continuations));
      else if (value && typeof value === 'object') collectVideoIds(value, out, continuations);
    }
  };

  const syncSavedFromPlaylist = async () => {
    const found = new Set();
    // 1차: 내부 API로 재생목록 읽기
    try {
      let data = await innertube('browse', { browseId: 'VLWL' });
      for (let page = 0; page < 20; page++) {
        const continuations = [];
        collectVideoIds(data, found, continuations);
        if (!continuations.length) break;
        data = await innertube('browse', { continuation: continuations[0] });
      }
    } catch (err) {
      console.error('[YT WL Button] API 동기화 실패, 페이지 방식으로 재시도', err);
    }
    // 2차: 재생목록 페이지를 직접 읽어 영상 ID 추출
    if (!found.size) {
      try {
        const res = await fetch(`${location.origin}/playlist?list=WL`, { credentials: 'include' });
        const html = await res.text();
        for (const m of html.matchAll(/"playlistVideoRenderer":\{"videoId":"([\w-]{11})"/g)) {
          found.add(m[1]);
        }
        for (const m of html.matchAll(/"contentId":"([\w-]{11})"/g)) {
          found.add(m[1]);
        }
        if (!found.size) {
          for (const m of html.matchAll(/"videoId":"([\w-]{11})","thumbnail"/g)) {
            found.add(m[1]);
          }
        }
      } catch (err) {
        console.error('[YT WL Button] 페이지 동기화 실패', err);
      }
    }
    console.log('[YT WL Button] 목록 동기화 결과:', found.size, '개');
    if (found.size) {
      found.forEach((id) => saved.add(id));
      persist();
      document.querySelectorAll(`.${BUTTON_CLASS}`).forEach((btn) => paint(btn, btn.dataset.videoId));
    }
  };


  // 화면에 보이는 영상마다 '나중에 볼 동영상'에 들어 있는지 직접 확인
  const checkedIds = new Set();
  let checkQueue = [];
  let checking = false;

  const checkOne = async (videoId) => {
    try {
      const data = await innertube('playlist/get_add_to_playlist', { videoIds: [videoId], excludeWatchLater: false });
      // 응답 구조가 바뀌어도 찾을 수 있게 playlistAddToOptionRenderer를 재귀 탐색
      const renderers = [];
      const walk = (node) => {
        if (!node || typeof node !== 'object') return;
        if (node.playlistAddToOptionRenderer) renderers.push(node.playlistAddToOptionRenderer);
        Object.values(node).forEach((v) => {
          if (Array.isArray(v)) v.forEach(walk);
          else walk(v);
        });
      };
      walk(data);
      const renderer = renderers.find((r) => r.playlistId === 'WL');
      if (!checkOne._logged) {
        checkOne._logged = true;
        console.log('[YT WL Button] 확인 응답 재생목록:', JSON.stringify(renderers.map((r) => [r.playlistId, r.containsSelectedVideos])));
      }
      if (!renderer) return; // 못 찾으면 기존 표시를 지우지 않음
      const contains = renderer.containsSelectedVideos === 'ALL' || renderer.containsSelectedVideos === true;
      if (contains && !saved.has(videoId)) {
        saved.add(videoId);
        persist();
        paintAll(videoId);
      }
      // contains가 false여도 기존 체크는 지우지 않는다. 계정/응답이 어긋난 경우
      // 멀쩡한 체크 기록까지 날아가는 걸 막기 위해서다. 제거는 버튼 클릭으로만.
    } catch (err) {
      console.error('[YT WL Button] 저장 여부 확인 실패', videoId, err);
    }
  };

  const runCheckQueue = async () => {
    if (checking) return;
    checking = true;
    while (checkQueue.length) {
      const videoId = checkQueue.shift();
      if (checkedIds.has(videoId)) continue;
      checkedIds.add(videoId);
      await checkOne(videoId);
    }
    checking = false;
  };

  const queueChecks = () => {
    document.querySelectorAll(`.${BUTTON_CLASS}`).forEach((btn) => {
      const id = btn.dataset.videoId;
      if (id && !checkedIds.has(id) && !checkQueue.includes(id)) checkQueue.push(id);
    });
    runCheckQueue();
  };

  const editWatchLater = async (videoId, add) => {
    const action = add
      ? { action: 'ACTION_ADD_VIDEO', addedVideoId: videoId }
      : { action: 'ACTION_REMOVE_VIDEO_BY_VIDEO_ID', removedVideoId: videoId };
    const data = await innertube('browse/edit_playlist', { playlistId: 'WL', actions: [action] });
    if (data.status && data.status !== 'STATUS_SUCCEEDED') {
      throw new Error(`처리 실패: ${data.status}`);
    }
  };

  // ---------- 버튼 ----------
  const style = document.createElement('style');
  style.textContent = `
    .${BUTTON_CLASS} {
      position: absolute;
      top: 8px;
      left: 8px;
      z-index: 20;
      width: 36px;
      height: 36px;
      border: none;
      border-radius: 8px;
      background: rgba(0, 0, 0, 0.85);
      color: #fff;
      font-size: 18px;
      line-height: 1;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      opacity: 1;
      padding: 0;
      touch-action: manipulation;
      -webkit-tap-highlight-color: transparent;
    }
    .${BUTTON_CLASS}:hover { background: rgba(0, 0, 0, 1); }
    .${BUTTON_CLASS}.saved { background: #065fd4; }
    .${BUTTON_CLASS}.busy { pointer-events: none; opacity: 0.6; }
  `;
  document.head.appendChild(style);

  const paint = (btn, videoId) => {
    const isSaved = saved.has(videoId);
    btn.textContent = isSaved ? '✓' : '＋';
    btn.classList.toggle('saved', isSaved);
    btn.title = isSaved ? '나중에 볼 동영상에서 제거' : '나중에 볼 동영상에 저장';
    btn.setAttribute('aria-label', btn.title);
  };

  const paintAll = (videoId) => {
    document.querySelectorAll(`.${BUTTON_CLASS}[data-video-id="${videoId}"]`)
      .forEach((btn) => paint(btn, videoId));
  };

  const onClick = async (event, videoId) => {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    const btn = event.currentTarget;
    if (btn.classList.contains('busy')) return;
    btn.classList.add('busy');

    const add = !saved.has(videoId);
    try {
      await editWatchLater(videoId, add);
      if (add) saved.add(videoId); else saved.delete(videoId);
      persist();
      paintAll(videoId);
    } catch (err) {
      console.error('[YT WL Button]', err);
      btn.textContent = '!';
      setTimeout(() => paint(btn, videoId), 1500);
    } finally {
      btn.classList.remove('busy');
    }
  };

  // ---------- 썸네일 찾기 ----------
  const videoIdFromHref = (href) => {
    try {
      const url = new URL(href, location.origin);
      if (url.pathname === '/watch') return url.searchParams.get('v');
      return null; // 쇼츠 등은 제외
    } catch {
      return null;
    }
  };

  const inShorts = (el) => !!el.closest(
    'ytd-rich-shelf-renderer[is-shorts], ytd-reel-shelf-renderer, ' +
    'ytm-shorts-lockup-view-model, ytd-shorts-lockup-view-model, ytm-reel-shelf-renderer, [is-shorts], ' +
    'a[href*="/shorts/"]'
  );

  const inPlaylistPanel = (anchor) => !!anchor.closest(
    'ytd-playlist-panel-renderer, ytd-playlist-panel-video-renderer, #playlist, ' +
    'ytm-playlist-panel-renderer, .playlist-panel, [class*="playlist-panel"]'
  );

  const attach = (anchor) => {
    const videoId = videoIdFromHref(anchor.getAttribute('href') || '');
    if (!videoId) return;
    if (inPlaylistPanel(anchor) || inShorts(anchor)) return;

    // 1.6.4까지 클릭이 정상이던 방식: 썸네일 컨테이너에 버튼을 얹는다.
    let container = anchor.closest(
      'ytd-thumbnail, yt-thumbnail-view-model, .video-thumbnail-container-compact, ' +
      '.media-item-thumbnail-container, yt-lockup-view-model, ytm-media-item'
    ) || anchor.parentElement;
    if (container === anchor) container = anchor.parentElement;
    if (!container) return;
    let btn = container.querySelector(`:scope > .${BUTTON_CLASS}`);
    if (!btn) {
      if (getComputedStyle(container).position === 'static') {
        container.style.position = 'relative';
      }
      btn = document.createElement('div');
      btn.setAttribute('role', 'button');
      btn.className = BUTTON_CLASS;
      btn.addEventListener('click', (e) => onClick(e, btn.dataset.videoId), true);
      container.appendChild(btn);
    }
    if (btn.dataset.videoId !== videoId) {
      btn.dataset.videoId = videoId;
      paint(btn, videoId);
    }
  };

  const scan = () => {
    document.querySelectorAll(`.${BUTTON_CLASS}`).forEach((btn) => {
      const host = btn.parentElement?.querySelector('a[href*="/watch?v="]');
      const hostId = host ? videoIdFromHref(host.getAttribute('href') || '') : null;
      if (inPlaylistPanel(btn) || inShorts(btn) || !hostId) btn.remove();
    });
    document.querySelectorAll('a[href*="/watch?v="]').forEach((anchor) => {
      // 썸네일 링크만: 이미지가 들어 있거나 썸네일 컨테이너인 경우
      if (anchor.querySelector('img, yt-image, .yt-core-image') ||
          anchor.id === 'thumbnail' ||
          anchor.classList.contains('media-item-thumbnail-container') ||
          anchor.classList.contains('yt-lockup-view-model__content-image')) {
        attach(anchor);
      }
    });
  };

  let scheduled = false;
  const scheduleScan = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      scan();
      clearTimeout(scheduleScan._t);
      scheduleScan._t = setTimeout(queueChecks, 800);
    });
  };

  new MutationObserver(scheduleScan).observe(document.body, { childList: true, subtree: true });
  document.addEventListener('yt-navigate-finish', scheduleScan);
  scan();
  syncSavedFromPlaylist().then(queueChecks);
  setTimeout(queueChecks, 1500);
})();

// ================= 쇼츠 자동 스크롤 =================
(() => {
    'use strict';

    if (document.getElementById('yte-shorts-panel')) return;

    const KEY = 'shorts-auto-v4-enabled';
    let enabled = true;
    try { enabled = localStorage.getItem(KEY) !== 'false'; } catch (e) { /* 기본값 유지 */ }

    let video = null;
    let source = '';
    let currentPath = '';
    let maxTime = 0;
    let lastTime = 0;
    let lastSeek = 0;
    let moving = false;
    let endListener = null;
    let seekListener = null;

    const isShorts = () => /^\/shorts\/[^/]+/.test(location.pathname);

    // 진단 패널
    const panel = document.createElement('div');
    panel.style.cssText = [
        'position:fixed',
        'right:12px',
        'bottom:calc(90px + env(safe-area-inset-bottom,0px))',
        'z-index:2147483647',
        'background:#202020',
        'color:white',
        'padding:12px',
        'border-radius:12px',
        'font:12px Arial',
        'width:170px',
        'box-shadow:0 3px 15px #0008'
    ].join(';');

    const toggle = document.createElement('button');
    const test = document.createElement('button');
    const info = document.createElement('div');

    [toggle, test].forEach(b => {
        b.style.cssText =
            'width:100%;padding:9px;margin-bottom:6px;' +
            'border:0;border-radius:7px;color:white;' +
            'font-weight:bold;cursor:pointer';
    });

    test.textContent = '다음 영상 테스트';
    test.style.background = '#555';
    info.style.cssText = 'line-height:1.6;white-space:pre-line';
    info.textContent = '영상 검색 중';

    panel.id = 'yte-shorts-panel';
    panel.append(toggle, test, info);
    document.documentElement.appendChild(panel);

    function status(message) {
        info.textContent = message;
        console.log('[Shorts Auto v4]', message);
    }

    function updateUI() {
        panel.style.display = isShorts() ? 'block' : 'none';
        toggle.textContent = enabled ? '자동 넘기기 ON' : '자동 넘기기 OFF';
        toggle.style.background = enabled ? '#d93025' : '#666';
    }

    // 활성 쇼츠 우선 탐색
    function getVideo() {
        const active = document.querySelector(
            'ytd-reel-video-renderer[is-active] video,' +
            'ytd-reel-video-renderer[active] video,' +
            'ytm-reel-video-renderer[is-active] video,' +
            'ytm-reel-video-renderer[active] video'
        );
        if (active) return active;

        const videos = [...document.querySelectorAll('video')];

        return videos.find(v =>
            !v.paused && v.readyState >= 2 &&
            v.getBoundingClientRect().width > 0
        ) || videos.find(v =>
            v.classList.contains('video-stream') &&
            v.getBoundingClientRect().width > 0
        ) || null;
    }

    function getNextButton() {
        const direct = document.querySelector(
            '#navigation-button-down button'
        );
        if (direct && !direct.disabled) return direct;

        return [...document.querySelectorAll('button')].find(b => {
            const label = (b.getAttribute('aria-label') || '').toLowerCase();
            return !b.disabled && (
                label === 'next video' ||
                label === '다음 동영상' ||
                label === '다음 영상'
            );
        });
    }

    function arrowFallback() {
        const opts = {
            key: 'ArrowDown',
            code: 'ArrowDown',
            keyCode: 40,
            which: 40,
            bubbles: true
        };
        document.dispatchEvent(new KeyboardEvent('keydown', opts));
    }

    // 버튼, 키보드, 스크롤 순으로 이동 시도
    function goNext(reason) {
        if (!isShorts() || moving) return;
        if (!enabled && reason !== '수동 테스트') return;

        moving = true;
        const oldPath = location.pathname;
        status('종료 감지: ' + reason + '\n이동 시도 중');

        const button = getNextButton();
        if (button) button.click();
        else arrowFallback();

        setTimeout(() => {
            if (location.pathname !== oldPath) return;

            arrowFallback();

            setTimeout(() => {
                if (location.pathname !== oldPath) return;

                const container = document.querySelector('#shorts-container, ytm-shorts-container, .shorts-container');
                if (container) {
                    container.scrollBy(0, 1);
                } else {
                    window.scrollBy(0, window.innerHeight);
                }

                setTimeout(() => {
                    if (location.pathname === oldPath) {
                        status('이동 실패\n다음 버튼/화면 구조 확인 필요');
                    }
                }, 1000);
            }, 500);
        }, 650);
    }

    function resetVideo(v) {
        if (video && endListener) {
            video.removeEventListener('ended', endListener);
            video.removeEventListener('seeking', seekListener);
        }

        video = v;
        source = v?.currentSrc || '';
        maxTime = 0;
        lastTime = 0;
        lastSeek = 0;
        moving = false;

        if (!v) return;

        endListener = () => {
            if (video === v && enabled) goNext('ended 이벤트');
        };
        seekListener = () => {
            lastSeek = performance.now();
        };

        v.addEventListener('ended', endListener);
        v.addEventListener('seeking', seekListener);

        status('영상 연결 성공\n재생 감시 중');
    }

    function monitor() {
        updateUI();
        if (!isShorts()) return;

        if (location.pathname !== currentPath) {
            currentPath = location.pathname;
            resetVideo(null);
        }

        const v = getVideo();

        if (!v) {
            status('재생 영상 탐색 중');
            return;
        }

        if (v !== video || (source && v.currentSrc &&
            source !== v.currentSrc)) {
            resetVideo(v);
        }

        if (!source && v.currentSrc) source = v.currentSrc;

        if (!enabled) {
            status('자동 넘기기 꺼짐');
            return;
        }

        // 반복 재생 해제
        v.loop = false;
        v.removeAttribute('loop');

        const duration = v.duration;
        const time = v.currentTime;

        if (!Number.isFinite(duration) || duration <= 0) {
            status('영상 길이 확인 중');
            return;
        }

        if (moving) return;

        if (!v.paused) maxTime = Math.max(maxTime, time);

        const manuallySeeked = performance.now() - lastSeek < 1200;

        // 정상 종료
        if (v.ended) {
            goNext('영상 종료');
            return;
        }

        // 반복 재생으로 종료 이벤트가 누락되는 경우
        const wasNearEnd = maxTime >= duration - 1.2;
        const restarted = time < 0.8 && lastTime > time + 0.3;

        if (wasNearEnd && restarted && !manuallySeeked && !v.paused) {
            goNext('반복 재생');
            return;
        }

        // 남은 시간이 극히 짧은 경우의 보조 감지
        const remaining = duration - time;
        if (!v.paused && time > 0.5 &&
            remaining >= 0 && remaining <= 0.05) {
            goNext('종료 직전 보조 감지');
            return;
        }

        lastTime = time;

        info.textContent =
            '감시 정상 작동\n' +
            '재생: ' + time.toFixed(1) + ' / ' +
            duration.toFixed(1) + '초\n' +
            '반복: ' + (v.loop ? 'ON' : 'OFF');
    }

    toggle.onclick = () => {
        enabled = !enabled;
        try { localStorage.setItem(KEY, String(enabled)); } catch (e) { /* 무시 */ }
        moving = false;
        updateUI();
    };

    test.onclick = () => {
        moving = false;
        goNext('수동 테스트');
    };

    setInterval(monitor, 100);
    monitor();
})();
