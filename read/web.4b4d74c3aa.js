/* Litera web reader: what only the web edition has — the offline copy (service worker), installing it as an app,
   updates, links to a page, and leaving an in-app browser. The book itself is core.js. */
(function(){
'use strict';
const $=id=>document.getElementById(id);
let CFG={}; try{ CFG=JSON.parse($('cfg').textContent); }catch(_){}
const L=window.LITERA;
const toast=(...a)=>{ if(L) L.toast(...a); };
const ua=navigator.userAgent||'';
const IOS=/iPhone|iPad|iPod/.test(ua)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
const ANDROID=/Android/i.test(ua);
const INAPP=/KAKAOTALK|Instagram|FBAN|FBAV|NAVER\(inapp|Line\/|DaumApps|everytimeApp|BAND\//i.test(ua);
const standalone=()=>(window.matchMedia&&matchMedia('(display-mode: standalone)').matches)||navigator.standalone===true;
const MB=b=>Math.max(1,Math.round(b/1e6))+'MB';
const store=(k,v)=>{ try{ if(v===undefined) return localStorage.getItem(k); if(v===null) localStorage.removeItem(k); else localStorage.setItem(k,v); }catch(_){ return null; } };

// ---------------- the service worker: keeps the reader and the pages for reading without a connection ----------------
const SW='serviceWorker' in navigator&&window.isSecureContext;
let saved=store('litera-saved')==='1', saving=false, wantReload=false;
function post(msg){ const c=navigator.serviceWorker&&navigator.serviceWorker.controller; if(c){ c.postMessage(msg); return true; } return false; }
if(SW){
  navigator.serviceWorker.register('sw.js',{scope:'./'}).then(reg=>{
    const ready=w=>{ if(w&&navigator.serviceWorker.controller) toast('새 판이 있습니다.','갱신',()=>{ wantReload=true; w.postMessage({type:'skip'}); },0); };
    if(reg.waiting) ready(reg.waiting);
    reg.addEventListener('updatefound',()=>{ const w=reg.installing; if(w) w.addEventListener('statechange',()=>{ if(w.state==='installed') ready(w); }); });
    setInterval(()=>reg.update().catch(()=>{}),3600e3);
  }).catch(e=>{ try{ console.warn('[Litera] service worker',e); }catch(_){} });
  navigator.serviceWorker.addEventListener('controllerchange',()=>{ if(wantReload){ wantReload=false; location.reload(); } });
  navigator.serviceWorker.addEventListener('message',e=>{
    const d=e.data||{};
    if(d.type==='progress'){ saving=true; toast('저장 중 '+Math.floor(100*d.done/d.total)+'%','',null,0); }
    else if(d.type==='saved'){ saving=false; saved=true; store('litera-saved','1');
      toast(d.failed?d.failed+'쪽 저장 실패. 연결 확인 후 다시 저장하십시오.':'저장 완료. 오프라인에서도 열립니다.'); }
    else if(d.type==='cleared'){ saved=false; store('litera-saved',null); toast('저장본 삭제 완료.'); }
    else if(d.type==='status'){ saved=d.have>=d.total; store('litera-saved',saved?'1':null); }
  });
  navigator.serviceWorker.ready.then(()=>post({type:'status'})).catch(()=>{});
}
function save(){
  if(!SW){ toast('이 브라우저는 저장을 지원하지 않습니다.'); return; }
  if(!navigator.onLine){ toast('오프라인에서는 저장할 수 없습니다.'); return; }
  if(navigator.storage&&navigator.storage.persist) navigator.storage.persist().catch(()=>{});
  const go=()=>{ if(!post({type:'save'})) toast('잠시 뒤 다시 시도하십시오.'); else toast('저장 중 0%','',null,0); };
  if(navigator.serviceWorker.controller) go(); else navigator.serviceWorker.ready.then(()=>setTimeout(go,300));
}

// ---------------- installing as an app ----------------
let deferred=null;
addEventListener('beforeinstallprompt',e=>{ e.preventDefault(); deferred=e; });
addEventListener('appinstalled',()=>{ deferred=null; toast('홈 화면에 추가됨.'); });
function install(){
  if(deferred){ const d=deferred; deferred=null; d.prompt(); if(d.userChoice) d.userChoice.catch(()=>{}); return; }
  if(IOS) help(true,'ios'); else help(true,'install');
}

// ---------------- a link to the open page ----------------
function share(){
  const url=location.href.split('#')[0]+(L?L.hashOf(L.spread()):'');
  const data={title:'LITERA No. 1',url};
  if(navigator.share&&(IOS||ANDROID)){ navigator.share(data).catch(()=>{}); return; }
  if(navigator.clipboard&&window.isSecureContext) navigator.clipboard.writeText(url).then(()=>toast('링크 복사됨.'),()=>toast(url,'',null,12000));
  else toast(url,'',null,12000);
}

// ---------------- out of an in-app browser ----------------
function outside(){
  const url=location.href;
  if(/KAKAOTALK/i.test(ua)){ location.href='kakaotalk://web/openExternal?url='+encodeURIComponent(url); return; }
  if(/Line\//i.test(ua)){ location.href=url+(url.includes('?')?'&':'?')+'openExternalBrowser=1'; return; }
  if(ANDROID){ const u=new URL(url); location.href='intent://'+u.host+u.pathname+u.search+u.hash+'#Intent;scheme='+u.protocol.replace(':','')+';package=com.android.chrome;end'; return; }
  toast('앱의 ⋯ 메뉴에서 ‘Safari로 열기’(‘기본 브라우저로 열기’)를 누르십시오.','',null,10000);
}

// ---------------- help: installing and saving ----------------
const HELP={
  install:'<h3>앱으로 설치</h3><ul><li>Chrome·Edge: 주소 표시줄의 설치 단추 또는 ⋮ 메뉴의 ‘앱 설치’·‘홈 화면에 추가’.</li></ul>',
  ios:'<h3>아이폰·아이패드</h3><ul><li>Safari에서 공유 단추 → ‘홈 화면에 추가’.</li></ul>',
  save:'<h3>오프라인</h3><ul><li>⋯ 메뉴의 ‘기기에 저장’: 전체(약 '+MB(CFG.saveBytes||0)+') 저장. 이후 연결 없이 열립니다.</li><li>확대용 큰 그림은 연결 상태에서만 받습니다.</li><li>삭제: ⋯ 메뉴의 ‘저장본 삭제’.</li></ul>'
};
function help(open,which){
  const x=$('helpx'); if(x){ x.innerHTML=(which==='ios'?HELP.ios+HELP.install:HELP.install+HELP.ios)+HELP.save; }
  $('help').classList.toggle('open',open);
  if(open){ const b=$('help').querySelector('.x'); if(b) b.focus();
    if(which){ const h=[...x.querySelectorAll('h3')].find(h=>which==='ios'?/아이폰/.test(h.textContent):/앱으로/.test(h.textContent)); if(h) h.scrollIntoView({block:'start'}); } }
}
const hx=$('helpx'); if(hx) hx.innerHTML=HELP.install+HELP.ios+HELP.save;

// ---------------- menu ----------------
if(L){
  if(INAPP) L.menuAdd({label:'다른 브라우저로 열기',fn:outside});
  L.menuAdd({label:'이 쪽 링크 복사',fn:share});
  L.menuAdd({label:()=>saved?'기기에 저장됨':'기기에 저장',sub:()=>saved?'다시 누르면 새로 받음':'오프라인용 · 약 '+MB(CFG.saveBytes||0),show:()=>SW&&!saving,fn:save});
  L.menuAdd({label:'저장본 삭제',show:()=>SW&&saved&&!saving,fn:()=>post({type:'clear'})});
  L.menuAdd({label:'홈 화면에 추가',show:()=>!standalone()&&!INAPP&&(!!deferred||IOS||ANDROID||SW),fn:install});
  L.onReady(()=>{ if(!navigator.onLine&&!saved) toast('오프라인: 본 적 없는 쪽은 열리지 않을 수 있습니다.'); });
}
addEventListener('offline',()=>{ if(!saved) toast('오프라인: 본 적 없는 쪽은 열리지 않을 수 있습니다.'); });
})();
