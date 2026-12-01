/* Litera site: the bar, the front page (the book turning, a search line, the day's pieces, lately read, the newsletter), the account (sign-up,
   sign-in, new password, sign-out, deleting the account), the reading code, bookmarks, sharing, comments, search,
   the editors' page (codes, permissions, comments), and opening the sealed words, the book and the PDF.
   The sign-in service is Firebase Authentication and Cloud Firestore, reached over their REST APIs (no SDK, nothing else loaded).
   Who may read is decided by Firestore's security rules (probe/v75/secret/firestore.rules), not by this script:
   - the issue's content key (keys/issue1) can be read by an editor (admins/{uid}), by an account an editor has allowed
     (grants/{uid}), or within a minute of giving a reading code;
   - a reading code is a document codes/{CODE} that only editors can make, read or list; giving it (passes/{uid}) is accepted
     only while the code is less than five minutes old.
   The key is kept for this visit only (sessionStorage: this tab, until it is closed or the reader signs out).
   Accounts are an ID and a password only: the sign-in service needs an address, so the ID becomes <id>@id.litera.invalid
   (.invalid is a name reserved never to exist; no mail is ever sent to it). No name or age is asked for or kept. A member
   who wants the newsletter by mail gives an address for that alone (subs/{uid}); a link in a mail confirms it or stops it. */
(function(){
'use strict';
const C=JSON.parse(document.getElementById('site').textContent);
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const LS={get(k){ try{ return localStorage.getItem(k); }catch(e){ return null; } },
          set(k,v){ try{ localStorage.setItem(k,v); return true; }catch(e){ return false; } },
          del(k){ try{ localStorage.removeItem(k); }catch(e){} }};
const KEY={get(){ try{ return sessionStorage.getItem('litera.k1'); }catch(e){ return null; } },
           set(v){ try{ sessionStorage.setItem('litera.k1',v); }catch(e){} },
           del(){ try{ sessionStorage.removeItem('litera.k1'); }catch(e){} LS.del('litera.k1'); }};
LS.del('litera.k1');                                   // the first test build kept it for good; this one keeps it for the visit
const b64={dec(t){ const s=atob(t), a=new Uint8Array(s.length); for(let i=0;i<s.length;i++) a[i]=s.charCodeAt(i); return a; }};
const TD=new TextDecoder();
function err(code){ const e=new Error(code); e.code=code; return e; }
const P=C.path;                                        // '/Litera/'
const ALPHA='ABCDEFGHJKMNPQRSTUVWXYZ23456789', CODE_RE=/^[A-HJKMNP-Z2-9]{8}$/, CODE_MIN=5;
const norm=c=>String(c||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
const pretty=c=>c.slice(0,4)+'-'+c.slice(4);
const IDDOM='id.litera.invalid', ID_RE=/^[a-z0-9_-]{4,20}$/;
const normId=v=>String(v||'').trim().toLowerCase(), toEmail=id=>id+'@'+IDDOM, idOf=e=>String(e||'').replace('@'+IDDOM,'');

// ---------------------------------------------------------------- the sign-in service
function FirebaseAPI(fb){
  const ID='https://identitytoolkit.googleapis.com/v1/accounts:', K='?key='+encodeURIComponent(fb.apiKey),
        ST='https://securetoken.googleapis.com/v1/token'+K,
        ROOT='projects/'+fb.projectId+'/databases/(default)/documents', FS='https://firestore.googleapis.com/v1/'+ROOT+'/';
  async function call(u,opt){
    let r; try{ r=await fetch(u,opt); }catch(e){ throw err('NETWORK'); }
    const j=await r.json().catch(()=>({}));
    if(!r.ok){                                         // Firestore names the error in 'status', the sign-in service in 'message'
      const e=(Array.isArray(j)?(j[0]||{}).error:j.error)||{}, m=(u.startsWith('https://firestore')?e.status:(e.message||e.status))||('HTTP_'+r.status);
      throw err(String(m).split(' ')[0]);
    }
    return j;
  }
  const post=(u,b)=>call(u,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});
  const sess=j=>({idToken:j.idToken,refreshToken:j.refreshToken,uid:j.localId,email:j.email,exp:Date.now()+((+j.expiresIn)||3600)*1000-120000});
  const auth=s=>({Authorization:'Bearer '+s.idToken});
  const str=v=>({stringValue:String(v)});
  // one write, with 'at' set to the server's time (the rules compare it with request.time)
  async function write(s,path,fields,mustBeNew){
    const w={update:{name:ROOT+'/'+path,fields},updateTransforms:[{fieldPath:'at',setToServerValue:'REQUEST_TIME'}]};
    if(mustBeNew) w.currentDocument={exists:false};
    const j=await call(FS.slice(0,-1)+':commit',{method:'POST',headers:Object.assign({'Content-Type':'application/json'},auth(s)),body:JSON.stringify({writes:[w]})});
    return Date.parse(j.commitTime);
  }
  async function list(s,col){
    let out=[], tok='';
    do{ const j=await call(FS+col+'?pageSize=300'+(tok?'&pageToken='+encodeURIComponent(tok):''),{headers:auth(s)});
        for(const d of j.documents||[]){ const f=d.fields||{}, o={id:d.name.split('/').pop()};
          for(const k in f) o[k]=f[k].stringValue??f[k].booleanValue??(f[k].timestampValue?Date.parse(f[k].timestampValue):null);
          out.push(o); }
        tok=j.nextPageToken||''; }while(tok);
    return out;
  }
  async function del(s,path){ try{ await call(FS+path,{method:'DELETE',headers:auth(s)}); }catch(e){ if(e.code!=='NOT_FOUND') throw e; } }
  async function query(s,q){                           // a query over one collection (one equality, or one ordering: no index to make)
    const j=await call(FS.slice(0,-1)+':runQuery',{method:'POST',headers:Object.assign({'Content-Type':'application/json'},auth(s)),body:JSON.stringify({structuredQuery:q})});
    const out=[]; for(const r of (Array.isArray(j)?j:[])){ const d=r.document; if(!d) continue; const f=d.fields||{}, o={id:d.name.split('/').pop()};
      for(const k in f) o[k]=f[k].stringValue??f[k].booleanValue??(f[k].timestampValue?Date.parse(f[k].timestampValue):null); out.push(o); }
    return out;
  }
  const plain=d=>{ const f=d.fields||{}, o={id:d.name.split('/').pop()}; for(const k in f) o[k]=f[k].stringValue??f[k].booleanValue??(f[k].timestampValue?Date.parse(f[k].timestampValue):null); return o; };
  async function open_(q){                              // a query anyone may run (no sign-in): what the rules let everyone read
    const j=await call(FS.slice(0,-1)+':runQuery'+K,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({structuredQuery:q})});
    return (Array.isArray(j)?j:[]).filter(r=>r.document).map(r=>plain(r.document));
  }
  const eq=(col,field,v,n)=>({from:[{collectionId:col}],where:{fieldFilter:{field:{fieldPath:field},op:'EQUAL',value:str(v)}},limit:n||500});
  const rid=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>'abcdefghijklmnopqrstuvwxyz0123456789'[b%36]).join('');
  const soft=async f=>{ try{ return await f(); }catch(e){ if(e.code!=='PERMISSION_DENIED'&&e.code!=='NOT_FOUND') throw e; } };
  return {
    async signUp(email,pw){ return sess(await post(ID+'signUp'+K,{email,password:pw,returnSecureToken:true})); },
    async signIn(email,pw){ return sess(await post(ID+'signInWithPassword'+K,{email,password:pw,returnSecureToken:true})); },
    async refresh(s){
      const j=await call(ST,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},
                             body:'grant_type=refresh_token&refresh_token='+encodeURIComponent(s.refreshToken)});
      return {idToken:j.id_token,refreshToken:j.refresh_token,uid:j.user_id,email:s.email,exp:Date.now()+((+j.expires_in)||3600)*1000-120000};
    },
    async setPassword(s,pw){ const j=await post(ID+'update'+K,{idToken:s.idToken,password:pw,returnSecureToken:true});
      return {idToken:j.idToken,refreshToken:j.refreshToken,uid:j.localId||s.uid,email:j.email||s.email,exp:Date.now()+((+j.expiresIn)||3600)*1000-120000}; },
    async policy(){ const j=await call('https://identitytoolkit.googleapis.com/v2/passwordPolicy'+K,{}); const o=j.customStrengthOptions||{};
      return {min:o.minPasswordLength||6,lower:!!o.containsLowercaseCharacter,upper:!!o.containsUppercaseCharacter,num:!!o.containsNumericCharacter,
              special:!!o.containsNonAlphanumericCharacter,allowed:(j.allowedNonAlphanumericCharacters||[]).join(''),on:j.enforcementState==='ENFORCE'}; },
    async remove(s){ await post(ID+'delete'+K,{idToken:s.idToken}); },
    async profile(s){ await write(s,'users/'+s.uid,{email:str(s.email)}); },
    async key(s){ const j=await call(FS+'keys/issue1',{headers:auth(s)}); return j.fields&&j.fields.k&&j.fields.k.stringValue; },
    async catalogKey(s){ const j=await call(FS+'catalog/issue1',{headers:auth(s)}); return j.fields&&j.fields.k&&j.fields.k.stringValue; },
    async redeem(s,code){ await write(s,'passes/'+s.uid,{code:str(code)}); },
    async isAdmin(s){ try{ await call(FS+'admins/'+s.uid,{headers:auth(s)}); return true; }catch(e){ if(e.code==='NOT_FOUND'||e.code==='PERMISSION_DENIED') return false; throw e; } },
    async hasGrant(s){ try{ await call(FS+'grants/'+s.uid,{headers:auth(s)}); return true; }catch(e){ if(e.code==='NOT_FOUND'||e.code==='PERMISSION_DENIED') return false; throw e; } },
    async forget(s){                                    // everything of the account; the separate things at once, the account's own record last
      await Promise.all([
        soft(async()=>{ await Promise.all((await query(s,eq('comments','uid',s.uid))).map(c=>del(s,'comments/'+c.id))); }),
        soft(async()=>{ await Promise.all((await query(s,eq('posts','uid',s.uid))).filter(x=>x.st!=='pub'&&x.st!=='gone').map(x=>del(s,'posts/'+x.id))); }),   // (pieces that are out stay: they carry no name)
        soft(()=>del(s,'marks/'+s.uid)), soft(()=>del(s,'subs/'+s.uid))]);
      await Promise.all([del(s,'passes/'+s.uid), del(s,'grants/'+s.uid), soft(()=>del(s,'roles/'+s.uid))]);      // (after the comments and pieces: finding those needs what these records allow)
      await del(s,'users/'+s.uid); },
    // bookmarks (the account's own), comments under a piece, reports of a comment
    async marks(s){ try{ const j=await call(FS+'marks/'+s.uid,{headers:auth(s)}); const v=j.fields&&j.fields.ids&&j.fields.ids.arrayValue&&j.fields.ids.arrayValue.values; return (v||[]).map(x=>x.stringValue); }
                    catch(e){ if(e.code==='NOT_FOUND') return []; throw e; } },
    async setMarks(s,ids){ await write(s,'marks/'+s.uid,{ids:{arrayValue:{values:ids.map(str)}}}); },
    comments:(s,a)=>query(s,eq('comments','a',a)),
    recentComments:s=>query(s,{from:[{collectionId:'comments'}],orderBy:[{field:{fieldPath:'at'},direction:'DESCENDING'}],limit:100}),
    async addComment(s,a,t){ const id=rid(); const at=await write(s,'comments/'+id,{a:str(a),uid:str(s.uid),who:str(s.email),t:str(t)},true); return {id,a,uid:s.uid,who:s.email,t,at}; },
    delComment:(s,id)=>del(s,'comments/'+id),
    async flag(s,id){ try{ await write(s,'flags/'+id,{c:str(id)},true); }catch(e){ if(!/EXIST|PRECONDITION/.test(e.code||'')) throw e; } },
    flags:s=>list(s,'flags'), delFlag:(s,id)=>del(s,'flags/'+id),
    // the newsletter by mail: the account's own address and day; a mail's link (the token) confirms or stops it without signing in
    async sub(s){ try{ const f=(await call(FS+'subs/'+s.uid,{headers:auth(s)})).fields||{}; const v=k=>f[k]&&(f[k].stringValue??f[k].booleanValue);
                       return {email:v('email')||'',day:v('day')||'sun',ok:v('ok')===true,off:v('off')===true}; }
                  catch(e){ if(e.code==='NOT_FOUND') return null; throw e; } },
    async setSub(s,email,day){ await write(s,'subs/'+s.uid,{email:str(email),day:str(day),t:str(rid()+rid()),ok:{booleanValue:false}}); },
    async subDay(s,day){ await call(FS+'subs/'+s.uid+'?updateMask.fieldPaths=day&currentDocument.exists=true',{method:'PATCH',headers:Object.assign({'Content-Type':'application/json'},auth(s)),body:JSON.stringify({fields:{day:str(day)}})}); },
    delSub:s=>del(s,'subs/'+s.uid),
    async subToken(uid,t,what){ const k=what==='ok'?'ok':'off';
      await call(FS+'subs/'+encodeURIComponent(uid)+'?updateMask.fieldPaths='+k+'&updateMask.fieldPaths=c&currentDocument.exists=true&key='+encodeURIComponent(fb.apiKey),
                 {method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({fields:{[k]:{booleanValue:true},c:str(t)}})}); },
    // roles (the chief editor gives them), the shelf's pieces, the line of notice
    async role(s){ if(await this.isAdmin(s)) return 'chief';
      try{ const j=await call(FS+'roles/'+s.uid,{headers:auth(s)}); const r=j.fields&&j.fields.r&&j.fields.r.stringValue; return r==='editor'||r==='writer'?r:''; }
      catch(e){ if(e.code==='NOT_FOUND'||e.code==='PERMISSION_DENIED') return ''; throw e; } },
    roles:s=>list(s,'roles'),
    async setRole(s,uid,r){ await write(s,'roles/'+uid,{r:str(r),by:str(s.uid)}); },
    delRole:(s,uid)=>del(s,'roles/'+uid),
    newId:rid,
    async pubPosts(){ const j=await call(FS+'shelf'+K+'&pageSize=300',{}); return (j.documents||[]).map(plain); },      // what is out: anyone may read it (no account in it)
    myPosts:s=>query(s,eq('posts','uid',s.uid)),
    allPosts:s=>list(s,'posts'),
    async post(s,id){ try{ return plain(await call(FS+'posts/'+encodeURIComponent(id),{headers:auth(s)})); }catch(e){ if(e.code==='NOT_FOUND'||e.code==='PERMISSION_DENIED') return null; throw e; } },
    async savePost(s,id,d,isNew,was){                  // 'up' (and 'at' on a new one) are set to the server's time: the rules look at them.
      const f={t:str(d.t),b:str(d.b),w:str(d.w||''),k:str(d.k),by:str(d.by||''),st:str(d.st)};       // was: the state before (pub or gone: its copy on the shelf goes when it is no longer out)
      if(d.note!=null) f.note=str(d.note); if(d.pa) f.pa={timestampValue:new Date(d.pa).toISOString()}; if(d.ed) f.ed=str(d.ed);
      if(isNew){ f.uid=str(s.uid); f.who=str(s.email); }
      const w={update:{name:ROOT+'/posts/'+id,fields:f},updateTransforms:[{fieldPath:'up',setToServerValue:'REQUEST_TIME'}]};
      if(isNew){ w.updateTransforms.push({fieldPath:'at',setToServerValue:'REQUEST_TIME'}); w.currentDocument={exists:false}; }
      else { w.updateMask={fieldPaths:Object.keys(f)}; w.currentDocument={exists:true}; }
      const ws=[w], out=d.st==='pub'||d.st==='gone';
      if(out) ws.push({update:{name:ROOT+'/shelf/'+id,fields:{t:f.t,b:f.b,w:f.w,k:f.k,by:f.by,st:f.st,pa:{timestampValue:new Date(d.pa||Date.now()).toISOString()}}},updateTransforms:[{fieldPath:'at',setToServerValue:'REQUEST_TIME'}]});
      else if(was==='pub'||was==='gone') ws.push({delete:ROOT+'/shelf/'+id});
      await call(FS.slice(0,-1)+':commit',{method:'POST',headers:Object.assign({'Content-Type':'application/json'},auth(s)),body:JSON.stringify({writes:ws})});
    },
    async delPost(s,id,out){ const ws=[{delete:ROOT+'/posts/'+id}]; if(out) ws.push({delete:ROOT+'/shelf/'+id});      // (out: its copy on the shelf too; only the editors may)
      await call(FS.slice(0,-1)+':commit',{method:'POST',headers:Object.assign({'Content-Type':'application/json'},auth(s)),body:JSON.stringify({writes:ws})}); },
    async notice(){ try{ const n=plain(await call(FS+'site/notice'+K,{})); return {t:n.t||'',u:n.u||''}; }catch(e){ if(e.code==='NOT_FOUND'||e.code==='PERMISSION_DENIED') return null; throw e; } },
    async setNotice(s,t,u){ await write(s,'site/notice',{t:str(t),u:str(u||'')}); },
    // the chief editor's page
    async newCode(s,code){ return write(s,'codes/'+code,{by:str(s.uid)},true); },
    codes:s=>list(s,'codes'), delCode:(s,c)=>del(s,'codes/'+c),
    users:s=>list(s,'users'), grants:s=>list(s,'grants'),
    async grant(s,uid){ await write(s,'grants/'+uid,{by:str(s.uid)},true); },
    revoke:(s,uid)=>del(s,'grants/'+uid)
  };
}
const API=C.test?window.LITERA_TEST_API:(C.fb?FirebaseAPI(C.fb):null);

const MSG={
  EMAIL_EXISTS:'이미 있는 아이디입니다.',
  INVALID_EMAIL:'아이디는 영어 소문자·숫자·-·_ 4~20자입니다.', MISSING_EMAIL:'아이디를 입력하십시오.',
  WEAK_PASSWORD:'비밀번호는 8자 이상입니다.', MISSING_PASSWORD:'비밀번호를 입력하십시오.',
  PASSWORD_DOES_NOT_MEET_REQUIREMENTS:'비밀번호 조건 미달(아래 안내).',
  INVALID_LOGIN_CREDENTIALS:'아이디나 비밀번호가 맞지 않습니다.', EMAIL_NOT_FOUND:'아이디나 비밀번호가 맞지 않습니다.',
  INVALID_PASSWORD:'아이디나 비밀번호가 맞지 않습니다.', USER_DISABLED:'사용 중지된 계정입니다.',
  TOO_MANY_ATTEMPTS_TRY_LATER:'시도 횟수 초과. 잠시 뒤 다시 시도하십시오.',
  OPERATION_NOT_ALLOWED:'가입과 로그인이 중단된 상태입니다.', NETWORK:'인터넷 연결을 확인하십시오.',
  SIGNED_OUT:'로그인이 만료되었습니다. 다시 로그인하십시오.',
  BAD_CODE:'코드가 맞지 않거나 5분이 지났습니다.',
  NO_KEY:'열쇠를 받지 못했습니다. 잠시 뒤 다시 시도하십시오.', STALE:'사이트 갱신 중입니다. 잠시 뒤 다시 시도하십시오.',
  NO_SERVICE:'회원 기능 준비 중입니다.', NO_CRYPTO:'이 브라우저에서는 열 수 없습니다. 최신 Chrome, Safari, Edge, Firefox를 쓰십시오.'
};
const AUTHGONE=new Set(['TOKEN_EXPIRED','INVALID_REFRESH_TOKEN','INVALID_ID_TOKEN','USER_NOT_FOUND','USER_DISABLED','CREDENTIAL_TOO_OLD_LOGIN_AGAIN','UNAUTHENTICATED','SIGNED_OUT']);
const say=e=>MSG[e&&e.code]||('잠시 뒤 다시 시도하십시오. ('+((e&&e.code)||'오류')+')');

// ---------------------------------------------------------------- the session (this browser) and the key (this visit)
const S={
  get(){ try{ return JSON.parse(LS.get('litera.auth')||'null'); }catch(e){ return null; } },
  set(s){ LS.set('litera.auth',JSON.stringify(s)); },
  clear(){ LS.del('litera.auth'); KEY.del(); try{ sessionStorage.removeItem('litera.k2'); sessionStorage.removeItem('litera.role'); }catch(e){} }
};
async function fresh(){
  let s=S.get(); if(!s||!API) return null;
  if(Date.now()<s.exp) return s;
  try{ s=await API.refresh(s); S.set(s); return s; }
  catch(e){ if(AUTHGONE.has(e.code)){ S.clear(); return null; } throw e; }
}
const hasKey=()=>!!KEY.get();
async function keyObj(){ const raw=KEY.get(); if(!raw) return null; return crypto.subtle.importKey('raw',b64.dec(raw),'AES-GCM',false,['decrypt']); }
async function unseal(buf,k){ return crypto.subtle.decrypt({name:'AES-GCM',iv:new Uint8Array(buf,0,12)},k,new Uint8Array(buf,12)); }
async function checkKey(raw){
  const k=await crypto.subtle.importKey('raw',b64.dec(raw),'AES-GCM',false,['decrypt']), c=b64.dec(C.kcheck);
  try{ await crypto.subtle.decrypt({name:'AES-GCM',iv:c.slice(0,12)},k,c.slice(12)); return true; }catch(e){ return false; }
}
async function takeKey(s){                             // the key, if the rules let this account have it now
  let raw; try{ raw=await API.key(s); }catch(e){ if(e.code==='PERMISSION_DENIED'||e.code==='NOT_FOUND') return false; throw e; }
  if(!raw) throw err('NO_KEY');
  if(!(await checkKey(raw))) throw err('STALE');
  KEY.set(raw); return true;
}
async function autoPass(){                             // editors and allowed accounts go through without a code;
  if(hasKey()) return true;                            // anyone else gives a code at each visit (even just after giving one in another tab)
  if(!window.crypto||!crypto.subtle) return false;
  const s=await fresh(); if(!s) return false;
  try{ if(!(await API.hasGrant(s))&&!(await myRole())) return false; return await takeKey(s); }catch(e){ return false; }
}
async function unlock(code){                           // a reading code -> the key, for this visit
  if(!window.crypto||!crypto.subtle) throw err('NO_CRYPTO');
  const s=await fresh(); if(!s) throw err('SIGNED_OUT');
  const c=norm(code); if(!CODE_RE.test(c)) throw err('BAD_CODE');
  try{ await API.redeem(s,c); }catch(e){ throw e.code==='PERMISSION_DENIED'?err('BAD_CODE'):(AUTHGONE.has(e.code)?(S.clear(),err('SIGNED_OUT')):e); }
  if(!(await takeKey(s))) throw err('BAD_CODE');
}

// ---------------------------------------------------------------- the contents (titles, pictures, opening paragraphs): for anyone signed in
// sealed with a second key, which Firestore gives to any signed-in account (catalog/issue1); kept for the visit like the first
let CATP=null, K2P=null;
function getCatalog(){
  if(CATP) return CATP;
  CATP=(async()=>{
    const s=await fresh(); if(!s) return null;
    if(!window.crypto||!crypto.subtle) throw err('NO_CRYPTO');
    const r=await fetch(C.catalog); if(!r.ok) throw err('HTTP_'+r.status); const buf=await r.arrayBuffer();
    for(let i=0;i<2;i++){
      let raw=null; try{ raw=sessionStorage.getItem('litera.k2'); }catch(e){}
      if(!raw){ try{ raw=await API.catalogKey(s); }catch(e){ throw e.code==='PERMISSION_DENIED'||e.code==='NOT_FOUND'?err('NO_CATALOG'):e; }
                if(!raw) throw err('NO_CATALOG'); try{ sessionStorage.setItem('litera.k2',raw); }catch(e){} K2P=null; }
      try{ const k=await crypto.subtle.importKey('raw',b64.dec(raw),'AES-GCM',false,['decrypt']);
           return JSON.parse(TD.decode(await unseal(buf,k))); }
      catch(e){ try{ sessionStorage.removeItem('litera.k2'); }catch(_){} }    // a key from before: ask again once
    }
    throw err('NO_CATALOG');
  })();
  CATP.catch(()=>{ CATP=null; });
  return CATP;
}
const LOCK_T='회원 공개 글', LOCK_A='로그인하면 미리보기가 늘고, 열람 코드를 넣으면 전문이 열립니다.';
function lockPanel(box,next,title,text){                // for anyone not signed in: what it is, the two steps, the way to join and back in
  box.replaceChildren(el('h2',{text:title||LOCK_T}),el('p',{text:text}),
    el('ol',{},el('li',{class:'now',text:'1 회원가입·로그인'}),el('li',{text:'2 열람 코드'})),
    el('div',{class:'btns'},el('a',{class:'btn k',href:accountURL(next,'join'),text:'회원가입'})),
    el('p',{class:'already'},'계정이 있으면 ',el('a',{href:accountURL(next),text:'로그인'})));
}
function signedOut(){ document.documentElement.removeAttribute('data-auth'); }   // show what anyone may see (it is already in the page)
function fill(box,html){ const t=document.createElement('template'); t.innerHTML=html; box.replaceChildren(t.content); hydrate(box); }   // our own pages, sealed by the build
// the pictures of the contents are sealed with the same key: opened as they come near the screen
function k2(){
  if(!K2P){ let raw=null; try{ raw=sessionStorage.getItem('litera.k2'); }catch(e){}
            K2P=raw?crypto.subtle.importKey('raw',b64.dec(raw),'AES-GCM',false,['decrypt']):Promise.reject(err('NO_CATALOG')); K2P.catch(()=>{ K2P=null; }); }
  return K2P;
}
async function showImg(img){
  const u=img.dataset.s; img.removeAttribute('data-s');
  try{ const r=await fetch(u); if(!r.ok) throw err('HTTP_'+r.status);
       img.src=URL.createObjectURL(new Blob([await unseal(await r.arrayBuffer(),await k2())],{type:'image/webp'})); }catch(e){}
}
function hydrate(root){
  const imgs=[...root.querySelectorAll('img[data-s]')]; if(!imgs.length) return;
  if(!('IntersectionObserver' in window)){ imgs.forEach(showImg); return; }
  const io=new IntersectionObserver(es=>{ for(const e of es) if(e.isIntersecting){ io.unobserve(e.target); showImg(e.target); } },{rootMargin:'800px 0px'});
  imgs.forEach(i=>io.observe(i));
}

// the issue page: anyone sees the parts, the titles and a line of each (in the page); signed in, the pages in the book too
async function contents(){
  const toc=$('#toc'); if(!toc) return;
  if(!API){ signedOut(); return; }
  let s=null; try{ s=await fresh(); }catch(e){ s=S.get(); }
  if(!s){ signedOut(); return; }
  try{ const c=await getCatalog(); if(!c){ signedOut(); return; } fill(toc,c.toc); }catch(e){}
  toc.classList.remove('pub');
}

// ---------------------------------------------------------------- small pieces of the page
function el(tag,attrs,...kids){
  const e=document.createElement(tag);
  for(const k in attrs||{}){ const v=attrs[k]; if(v==null||v===false) continue; if(k==='on') for(const t in v) e.addEventListener(t,v[t]); else if(k==='text') e.textContent=v; else e.setAttribute(k,v===true?'':v); }
  for(const c of kids) if(c!=null&&c!==false) e.append(c);
  return e;
}
function busy(btn,on,label){ if(!btn) return; if(on){ btn.dataset.l=btn.textContent; btn.disabled=true; btn.textContent=label||'처리 중…'; } else { btn.disabled=false; if(btn.dataset.l) btn.textContent=btn.dataset.l; } }
function msg(box,text,kind){ if(!box) return; box.textContent=text||''; box.className='msg'+(kind?' '+kind:''); }
const NEXT=/^(home|read|a\/[\w-]+|issues\/\d+|issues\/\d+\/[\w-]+|issues|join|admin|saved|letter|search|shelf|desk|board)$/;
function nextURL(n){ return n==='home'?P:(n&&NEXT.test(n)?P+n+'/':null); }
function accountURL(next,tab){ const q=new URLSearchParams(); if(tab) q.set('tab',tab); if(next) q.set('next',next); const t=q.toString(); return P+'account/'+(t?'?'+t:''); }
const mmss=ms=>{ ms=Math.max(0,ms); const s=Math.ceil(ms/1000); return Math.floor(s/60)+':'+String(s%60).padStart(2,'0'); };

function bar(){
  const a=$('.acct'); if(a){ const s=S.get(); a.textContent=s?'계정':'로그인'; a.classList.toggle('in',!!s); a.href=P+'account/'; }
  if(S.get()) staffLinks(); else { ROLEP=null; for(const x of $$('.top nav .staff')) x.remove(); }
  const g=$('.top a.ic'); if(g&&!g.dataset.on){ g.dataset.on=1; g.addEventListener('click',e=>{ if($('#q')||e.ctrlKey||e.metaKey||e.shiftKey) return; e.preventDefault(); quickSearch(); }); }
  const top=$('.top'), stage=$('.stage');
  if(top&&stage&&!top.dataset.on){ top.dataset.on=1; const f=()=>top.classList.toggle('over',scrollY<stage.offsetHeight-76&&!$('.top nav').classList.contains('open'));
    f(); addEventListener('scroll',f,{passive:true}); addEventListener('resize',f); top.addEventListener('click',()=>setTimeout(f,0)); }
  const m=$('.menu'), n=$('.top nav');
  if(m&&n&&!m.dataset.on){ m.dataset.on=1; m.addEventListener('click',()=>{ const o=n.classList.toggle('open'); m.setAttribute('aria-expanded',o); }); }
}

// the form that takes a reading code
function codeForm(onDone){
  const box=el('p',{class:'msg','aria-live':'polite'});
  const inp=el('input',{type:'text',id:'code',class:'codein',autocomplete:'off',autocapitalize:'characters',spellcheck:'false',placeholder:'XXXX-XXXX',maxlength:'14',required:true});
  const go=el('button',{class:'btn k go',type:'submit',text:'코드 입력'});
  const f=el('form',{class:'code',novalidate:true},el('label',{for:'code',text:'열람 코드'}),inp,go,box,
             el('p',{class:'small',text:'코드는 편집부가 발급하며 5분간 유효합니다. 입력하면 창을 닫거나 로그아웃할 때까지 열립니다.'}));
  f.addEventListener('submit',async e=>{
    e.preventDefault(); if(!inp.value.trim()){ msg(box,'코드를 입력하십시오.','err'); inp.focus(); return; }
    busy(go,true,'확인 중…'); msg(box,'');
    try{ await unlock(inp.value); msg(box,'열림.','ok'); onDone&&onDone(); }
    catch(x){ msg(box,say(x),'err'); if(x.code==='SIGNED_OUT') setTimeout(()=>location.href=accountURL(C.next),1200); }
    finally{ busy(go,false); }
  });
  return f;
}

// ---------------------------------------------------------------- a piece: the rest of the words behind the gate
async function piece(){
  const gate=$('#gate'), body=$('#body'), head=$('#storyhead'), foot=$('#storyfoot'); if(!gate||!body) return;
  const steps=(a,b)=>el('ol',{},el('li',{class:a},'1 회원가입·로그인'),el('li',{class:b},'2 열람 코드'));
  async function open(){
    gate.replaceChildren(el('p',{class:'small',text:'여는 중…'}));
    try{
      const k=await keyObj(); const r=await fetch(C.sealed); if(!r.ok) throw err('HTTP_'+r.status);
      let h; try{ h=TD.decode(await unseal(await r.arrayBuffer(),k)); }catch(e){ KEY.del(); throw err('STALE_KEY'); }
      const t=document.createElement('template'); t.innerHTML=h;    // our own words, sealed by the build
      body.classList.remove('fade','tease','pub'); body.replaceChildren(t.content);
      gate.remove(); document.dispatchEvent(new Event('litera:open')); comments();
    }catch(e){
      if(e.code==='STALE_KEY'){ show(); return; }
      gate.replaceChildren(el('p',{class:'msg err',text:'열지 못했습니다. '+say(e)}),el('button',{class:'btn l',type:'button',text:'재시도',on:{click:open}}));
    }
  }
  async function show(){
    if(!API){ signedOut(); gate.classList.remove('out'); gate.replaceChildren(el('h2',{text:LOCK_T}),el('p',{text:MSG.NO_SERVICE})); return; }
    let s=null; try{ s=await fresh(); }catch(e){ s=S.get(); }
    if(!s){ signedOut(); if(!gate.classList.contains('out')){ gate.classList.add('out'); lockPanel(gate,C.next,LOCK_T,LOCK_A); } return; }
    gate.classList.remove('out');
    if(head&&!head.dataset.on){
      gate.replaceChildren(el('p',{class:'small',text:'불러오는 중…'}));
      try{ const a=(await getCatalog()).a[C.id]; if(!a) throw err('NOT_FOUND');
           fill(head,a.head); fill(body,a.preview); body.classList.remove('tease','pub'); body.classList.add('fade'); if(foot) fill(foot,a.foot); head.dataset.on=1;
           document.title=a.title+' — LITERA'; tools(); }
      catch(e){ body.classList.remove('pub'); head.dataset.on=1; }   // no fuller contents: what anyone sees stays, and the code still opens the rest
    }
    if(hasKey()) return open();
    if(await autoPass()) return open();
    gate.replaceChildren(el('h2',{text:'열람 코드 입력'}),
      el('p',{text:idOf(s.email)+' 로그인. 코드를 넣으면 전문과 지면이 열립니다.'}),steps('ok','now'),codeForm(open));
  }
  tools(); LS.set('litera.last',JSON.stringify({id:C.id,t:C.title,at:Date.now()})); Seen.add(C.id,C.title);
  show();
}

// what this browser has opened: marks in the lists, the front page's 'lately', the 'not yet read' filter
const Seen={ ids(){ try{ return JSON.parse(LS.get('litera.read')||'[]'); }catch(e){ return []; } },
  add(id,t){ if(!id) return; const a=this.ids().filter(x=>x!==id); a.unshift(id); LS.set('litera.read',JSON.stringify(a.slice(0,400)));
    let h=[]; try{ h=JSON.parse(LS.get('litera.hist')||'[]'); }catch(e){} h=h.filter(x=>x.id!==id); h.unshift({id,t,at:Date.now()}); LS.set('litera.hist',JSON.stringify(h.slice(0,12))); },
  hist(){ try{ return JSON.parse(LS.get('litera.hist')||'[]'); }catch(e){ return []; } },
  mark(root){ const set=new Set(this.ids()); if(!set.size) return;
    for(const a of (root||document).querySelectorAll('a[href*="/a/"]')){ const m=/\/a\/([\w-]+)\/$/.exec(a.getAttribute('href')||''); if(m&&set.has(m[1])&&a.closest('.toc,.list,.tiles')) a.classList.add('seen'); } } };

// ---------------------------------------------------------------- a piece's tools: bookmark, share, the size of the letters
function toast(t){
  let e=$('.toast'); if(!e){ e=el('div',{class:'toast',role:'status','aria-live':'polite'}); document.body.append(e); }
  e.textContent=t; requestAnimationFrame(()=>e.classList.add('on')); clearTimeout(toast.t); toast.t=setTimeout(()=>e.classList.remove('on'),2800);
}
function icon(d){ const t=document.createElement('template'); t.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true">'+d+'</svg>'; return t.content.firstChild; }
const Marks={ p:null,
  async get(){ const s=await fresh(); if(!s||!API.marks) return null; if(!this.p) this.p=API.marks(s).catch(e=>{ this.p=null; throw e; }); return this.p; },
  async toggle(id){ const s=await fresh(); if(!s) throw err('SIGNED_OUT'); let ids=((await this.get())||[]).slice(); const i=ids.indexOf(id);
    if(i>=0) ids.splice(i,1); else ids.unshift(id); ids=ids.slice(0,300); await API.setMarks(s,ids); this.p=Promise.resolve(ids); return i<0; } };
const FS_STEPS=[16,17,18,20,22];
function share(title){
  const url=location.href.split('#')[0].split('?')[0], data={title:title+' — 리테라',url};
  const copied=()=>toast('주소 복사됨.');
  if(navigator.share&&/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)){ navigator.share(data).catch(()=>{}); return; }
  if(navigator.clipboard&&navigator.clipboard.writeText){ navigator.clipboard.writeText(url).then(copied,()=>fallback()); } else fallback();
  function fallback(){ const i=el('input',{value:url,readonly:true,class:'sr'}); document.body.append(i); i.select(); try{ document.execCommand('copy'); copied(); }catch(e){ toast(url); } i.remove(); }
}
function tools(){
  const box=$('.byline .tools'); if(!box||box.dataset.on) return; box.dataset.on=1;
  const mk=el('button',{class:'tool',type:'button','aria-pressed':'false',title:'책갈피'},icon('<path d="M6.5 4h11v16l-5.5-3.8L6.5 20z"/>'),el('span',{text:'책갈피'}));
  const sh=el('button',{class:'tool',type:'button',title:'공유'},icon('<path d="M12 15V4M8 8l4-4 4 4M5 12.5V20h14v-7.5"/>'),el('span',{text:'공유'}));
  const sm=el('button',{class:'tool',type:'button',title:'글자 작게','aria-label':'글자 작게',text:'가−'}), bg=el('button',{class:'tool',type:'button',title:'글자 크게','aria-label':'글자 크게',text:'가+'});
  box.replaceChildren(mk,sh,sm,bg);
  const set=on=>{ mk.setAttribute('aria-pressed',String(!!on)); mk.lastChild.textContent=on?'책갈피됨':'책갈피'; };
  Marks.get().then(ids=>{ if(ids) set(ids.includes(C.id)); }).catch(()=>{});
  mk.onclick=async()=>{
    if(!S.get()){ toast('책갈피: 로그인 필요.'); setTimeout(()=>location.href=accountURL(C.next),900); return; }
    mk.disabled=true;
    try{ const on=await Marks.toggle(C.id); set(on); toast(on?'책갈피 추가.':'책갈피 해제.'); }
    catch(e){ toast(e.code==='PERMISSION_DENIED'?'책갈피 준비 중.':'책갈피 변경 실패. '+say(e)); }
    finally{ mk.disabled=false; }
  };
  sh.onclick=()=>share(C.title||document.title);
  const size=d=>{ const cur=+LS.get('litera.fs')||18; let i=FS_STEPS.indexOf(cur); if(i<0) i=2; i=Math.max(0,Math.min(FS_STEPS.length-1,i+d));
    LS.set('litera.fs',String(FS_STEPS[i])); document.documentElement.style.setProperty('--fs',FS_STEPS[i]+'px'); };
  sm.onclick=()=>size(-1); bg.onclick=()=>size(1);
}

// ---------------------------------------------------------------- comments: under a piece once it is open (readers who were let in)
const when=t=>{ const d=new Date(t); return d.getFullYear()+'. '+(d.getMonth()+1)+'. '+d.getDate()+'.'; };
async function comments(cid,box_){                     // cid: the piece's name for comments (a shelf piece: 's-' + its name); by default this page's piece
  const box=box_||$('#cmts'), A=cid||C.id; if(!box||!API||!API.comments||box.dataset.on) return;
  let s=null; try{ s=await fresh(); }catch(e){} if(!s) return;
  let rows; try{ rows=await API.comments(s,A); }catch(e){ return; }     // the rules are not there yet, or this account may not read them: no section
  box.dataset.on=1; box.hidden=false;
  let adm=false; try{ adm=can.edit(await myRole()); }catch(e){}
  const list=el('div'), note=el('p',{class:'msg','aria-live':'polite'}), head=el('h2',{text:'댓글'});
  const ta=el('textarea',{maxlength:'600',placeholder:'댓글','aria-label':'댓글 쓰기'}), send=el('button',{class:'btn k',type:'submit',text:'등록'});
  const form=el('form',{},ta,el('div',{class:'row'},el('p',{class:'small',text:idOf(s.email)+' 아이디로 등록. 이름·연락처는 쓰지 마십시오.'}),send),note);
  function draw(){
    rows.sort((a,b)=>(a.at||0)-(b.at||0)); head.textContent=rows.length?'댓글 '+rows.length:'댓글';
    list.replaceChildren(...rows.map(c=>{
      const mine=c.uid===s.uid, acts=el('div',{class:'act'});
      if(mine||adm) acts.append(el('button',{class:'linkbtn',type:'button',text:'삭제',on:{click:async e=>{ const b=e.currentTarget; if(b.dataset.sure!=='1'){ b.dataset.sure='1'; b.textContent='삭제 확인'; setTimeout(()=>{ b.dataset.sure=''; b.textContent='삭제'; },4000); return; }
        try{ await API.delComment(await fresh(),c.id); rows=rows.filter(x=>x.id!==c.id); draw(); }catch(x){ msg(note,'삭제 실패. '+say(x),'err'); } }}}));
      if(!mine) acts.append(el('button',{class:'linkbtn',type:'button',text:'신고',on:{click:async e=>{ const b=e.currentTarget; try{ await API.flag(await fresh(),c.id); b.textContent='신고됨'; b.disabled=true; }catch(x){ msg(note,'신고 실패. '+say(x),'err'); } }}}));
      return el('div',{class:'cmt'},el('p',{class:'who'},idOf(c.who)||'회원',el('span',{text:c.at?when(c.at):''})),el('p',{class:'txt',text:c.t||''}),acts);
    }));
  }
  let last=0;
  form.addEventListener('submit',async e=>{
    e.preventDefault(); const t=ta.value.trim();
    if(!t){ msg(note,'내용을 입력하십시오.','err'); ta.focus(); return; }
    if(t.length>600){ msg(note,'600자 이내.','err'); return; }
    if(Date.now()-last<20000){ msg(note,'잠시 뒤 다시 등록하십시오.','err'); return; }
    busy(send,true,'등록 중…'); msg(note,'');
    try{ const c=await API.addComment(await fresh(),A,t); rows.push(c); last=Date.now(); ta.value=''; draw(); }
    catch(x){ msg(note,x.code==='PERMISSION_DENIED'?'댓글: 전문을 연 회원 전용.':'등록 실패. '+say(x),'err'); }
    finally{ busy(send,false); }
  });
  box.replaceChildren(head,el('p',{class:'small',text:'전문을 연 회원에게만 보입니다. 부적절한 댓글은 편집부가 삭제합니다.'}),form,list); draw();
}

// ---------------------------------------------------------------- the issue page: the PDF
function parts(){                                      // the issue page: the six parts as tabs over the one list (the address keeps the choice)
  const nav=$('#parts'), toc=$('#toc'); if(!nav||!toc) return;
  const show=a=>{ for(const b of nav.children) b.setAttribute('aria-pressed',String((b.dataset.a||'')===a));
    for(const sec of toc.querySelectorAll('section[data-a]')) sec.hidden=!!a&&sec.dataset.a!==a; };
  nav.addEventListener('click',e=>{ const b=e.target.closest('button'); if(!b) return; const a=b.dataset.a||''; show(a);
    try{ history.replaceState(null,'',a?'#'+a:location.pathname+location.search); }catch(_){} });
  const cur=()=>{ const h=location.hash.slice(1); return [...nav.children].some(b=>b.dataset.a===h)?h:''; };
  show(cur()); addEventListener('hashchange',()=>show(cur()));
  new MutationObserver(()=>{ show([...nav.children].find(b=>b.getAttribute('aria-pressed')==='true').dataset.a||''); Seen.mark(toc); }).observe(toc,{childList:true});
}
function issue(){
  parts();
  const pdf=$('#pdf'); if(!pdf) return;
  pdf.addEventListener('click',async e=>{
    e.preventDefault();
    const box=$('#pdfmsg');
    if(!hasKey()&&!(await autoPass())){ location.href=accountURL(C.next); return; }
    busy(pdf,true,'수신 0%');
    try{
      const k=await keyObj(); const r=await fetch(C.pdf); if(!r.ok) throw err('HTTP_'+r.status);
      const total=+r.headers.get('Content-Length')||C.pdfBytes||0;
      let buf;
      if(r.body&&r.body.getReader&&total){
        const rd=r.body.getReader(), all=new Uint8Array(total); let got=0;
        for(;;){ const {done,value}=await rd.read(); if(done) break; if(got+value.length>all.length) throw err('SIZE'); all.set(value,got); got+=value.length; pdf.textContent='수신 '+Math.floor(got*100/total)+'%'; }
        buf=all.buffer.slice(0,got);
      } else buf=await r.arrayBuffer();
      pdf.textContent='해제 중…';
      let plain; try{ plain=await unseal(buf,k); }catch(x){ KEY.del(); throw err('STALE'); }
      const u=URL.createObjectURL(new Blob([plain],{type:'application/pdf'}));
      const a=el('a',{href:u,download:C.pdfName}); document.body.append(a); a.click(); a.remove();
      setTimeout(()=>URL.revokeObjectURL(u),60000);
      msg(box,'저장 완료.','ok');
    }catch(x){ msg(box,'PDF 수신 실패. '+say(x),'err'); }
    finally{ busy(pdf,false); }
  });
}

// ---------------------------------------------------------------- the account page
function account(){
  const root=$('#account'); if(!root) return;
  const q=new URLSearchParams(location.search), next=q.get('next');
  if(next&&NEXT.test(next)) C.next=next;
  const go=()=>{ const u=nextURL(C.next); if(u) location.href=u; else render(); };
  if(!API){ root.replaceChildren(el('p',{class:'done',text:MSG.NO_SERVICE})); return; }

  function field(id,label,type,extra){ return [el('label',{for:id,text:label}),el('input',Object.assign({id,name:id,type,required:true},extra||{}))]; }
  const idField=(hint)=>[...field('uid_','아이디','text',{autocomplete:'username',autocapitalize:'none',spellcheck:'false',maxlength:'20','aria-describedby':hint?'idrule':null}),
    hint?el('p',{class:'small',id:'idrule',text:'영어 소문자·숫자·-·_ 4~20자. 이름·학번·전화번호는 쓰지 마십시오.'}):null];
  // the password rules of the service (Authentication > Settings > Password policy), shown and checked before sending
  function pwRules(f){
    let pol={min:8};
    const rule=()=>{ const r=[Math.max(8,pol.min||0)+'자 이상']; if(pol.num) r.push('숫자'); if(pol.special) r.push('특수문자(예: ! @ # - _ .)'); if(pol.upper) r.push('영어 대문자'); if(pol.lower) r.push('영어 소문자');
      return r.length>1?r[0]+', '+r.slice(1).join('·')+'를 하나 이상':r[0]; };
    if(API.policy) API.policy().then(p=>{ if(p&&p.on!==false){ pol=p; const t=f.querySelector('#pwrule'); if(t) t.textContent=rule(); } }).catch(()=>{});
    return function missing(pw){
      const m=[]; if(pw.length<Math.max(8,pol.min||0)) m.push(Math.max(8,pol.min||0)+'자 이상');
      if(pol.num&&!/[0-9]/.test(pw)) m.push('숫자'); if(pol.upper&&!/[A-Z]/.test(pw)) m.push('영어 대문자'); if(pol.lower&&!/[a-z]/.test(pw)) m.push('영어 소문자');
      if(pol.special&&![...pw].some(c=>(pol.allowed||'^$*.[]{}()?"!@#%&/\\,><\':;|_~`-').includes(c))) m.push('특수문자');
      return m;
    };
  }
  function signin(){
    const box=el('p',{class:'msg','aria-live':'polite'}), btn=el('button',{class:'btn k go',type:'submit',text:'로그인'});
    const f=el('form',{novalidate:true},...idField(false),
      ...field('pw','비밀번호','password',{autocomplete:'current-password'}),btn,box,
      el('p',{class:'small',text:'비밀번호는 복구할 수 없습니다. 잊었다면 새 아이디로 가입하십시오.'}));
    f.addEventListener('submit',async e=>{
      e.preventDefault(); const id=normId(f.uid_.value), pw=f.pw.value;
      if(!id||!pw){ msg(box,'아이디와 비밀번호를 입력하십시오.','err'); return; }
      if(!ID_RE.test(id)){ msg(box,MSG.INVALID_LOGIN_CREDENTIALS,'err'); return; }
      busy(btn,true); msg(box,'');
      try{ S.set(await API.signIn(toEmail(id),pw)); bar(); if(await autoPass()) go(); else render(); }
      catch(x){ msg(box,say(x),'err'); } finally{ busy(btn,false); }
    });
    return f;
  }
  function join(){
    const box=el('p',{class:'msg','aria-live':'polite'}), btn=el('button',{class:'btn k go',type:'submit',text:'가입'});
    const f=el('form',{novalidate:true},...idField(true),
      ...field('pw','비밀번호','password',{autocomplete:'new-password',minlength:'8','aria-describedby':'pwrule'}),
      el('p',{class:'small',id:'pwrule',text:'8자 이상'}),
      ...field('pw2','비밀번호 확인','password',{autocomplete:'new-password'}),
      btn,box,el('p',{class:'small',text:'아이디와 비밀번호만 받습니다. 비밀번호는 암호화되어 저장되며 복구할 수 없습니다.'}));
    const missing=pwRules(f);
    f.addEventListener('submit',async e=>{
      e.preventDefault(); const id=normId(f.uid_.value), pw=f.pw.value;
      if(!ID_RE.test(id)) return msg(box,MSG.INVALID_EMAIL,'err');
      const miss=missing(pw); if(miss.length) return msg(box,'비밀번호 조건 미달: '+miss.join(', '),'err');
      if(pw!==f.pw2.value) return msg(box,'비밀번호 확인 불일치.','err');
      busy(btn,true,'가입 중…'); msg(box,'');
      try{
        const s=await API.signUp(toEmail(id),pw); S.set(s); bar();
        try{ await API.profile(s); }catch(x){ LS.set('litera.profile','retry'); }   // tried again at the next visit
        render('가입 완료.');
      }catch(x){ msg(box,say(x),'err'); } finally{ busy(btn,false); }
    });
    return f;
  }
  function changePw(s,box){
    const b=el('button',{class:'btn k',type:'submit',text:'변경'});
    const f=el('form',{novalidate:true,class:'pwform'},...field('pw','새 비밀번호','password',{autocomplete:'new-password','aria-describedby':'pwrule'}),
      el('p',{class:'small',id:'pwrule',text:'8자 이상'}),...field('pw2','새 비밀번호 확인','password',{autocomplete:'new-password'}),
      el('div',{class:'btns mt'},b,el('button',{class:'btn l',type:'button',text:'취소',on:{click:()=>render()}})));
    const missing=pwRules(f);
    f.addEventListener('submit',async e=>{
      e.preventDefault(); const pw=f.pw.value; const miss=missing(pw);
      if(miss.length) return msg(box,'비밀번호 조건 미달: '+miss.join(', '),'err');
      if(pw!==f.pw2.value) return msg(box,'비밀번호 확인 불일치.','err');
      busy(b,true);
      try{ const t=await fresh(); if(!t) throw err('SIGNED_OUT'); S.set(await API.setPassword(t,pw)); render('비밀번호 변경 완료.'); }
      catch(x){ busy(b,false); msg(box,x.code==='CREDENTIAL_TOO_OLD_LOGIN_AGAIN'||x.code==='SIGNED_OUT'?'다시 로그인한 뒤 변경하십시오.':say(x),'err'); }
    });
    return f;
  }
  let panel;
  async function render(note){
    let s=null; try{ s=await fresh(); }catch(e){ s=S.get(); }
    if(!s){
      const tab=q.get('tab')==='join'?'join':'in';
      const t1=el('button',{role:'tab','aria-selected':String(tab==='in'),text:'로그인'}), t2=el('button',{role:'tab','aria-selected':String(tab==='join'),text:'회원가입'});
      panel=el('div',{role:'tabpanel'},tab==='join'?join():signin());
      t1.onclick=()=>{ t1.setAttribute('aria-selected','true'); t2.setAttribute('aria-selected','false'); panel.replaceChildren(signin()); };
      t2.onclick=()=>{ t2.setAttribute('aria-selected','true'); t1.setAttribute('aria-selected','false'); panel.replaceChildren(join()); };
      root.replaceChildren(el('div',{class:'tabs',role:'tablist'},t1,t2),panel); return;
    }
    if(LS.get('litera.profile')==='retry'){ API.profile(s).then(()=>LS.del('litera.profile'),()=>{}); }
    const box=el('p',{class:'msg','aria-live':'polite'});
    const parts=[el('p',{class:'small',text:'아이디'}),el('p',{class:'who',text:idOf(s.email)})];
    if(note) parts.push(el('p',{class:'done',text:note}));
    const passed=hasKey()||await autoPass();
    if(passed&&!note&&nextURL(C.next)&&C.next!=='admin'){ location.replace(nextURL(C.next)); return; }   // sent here by a locked page: straight back
    if(passed){
      parts.push(el('p',{class:'done',text:'전문·지면·PDF 열람 가능(이 창).'}),
        el('div',{class:'btns mt'},el('a',{class:'btn k',href:P+'read/',text:'지면 보기'}),el('a',{class:'btn l',href:P+'issues/1/',text:'차례·PDF'})));
      const n=nextURL(C.next); if(n&&C.next!=='admin') parts.push(el('p',{class:'small mt'},el('a',{href:n,class:'linkbtn',text:'이전 화면'})));
    } else parts.push(codeForm(go));
    const subline=el('span'); parts.push(el('p',{class:'small mt'},el('a',{href:P+'saved/',class:'linkbtn',text:'책갈피'}),subline));
    mailOn().then(async m=>{ if(!m.on||!API.sub) return; let u=null; try{ u=await API.sub(s); }catch(e){ return; }
      subline.replaceChildren(' · ',el('a',{href:P+'letter/#sub',class:'linkbtn',text:u&&!u.off?(u.ok?'뉴스레터 메일: '+(u.day==='mon'?'월요일':'일요일'):'뉴스레터 메일: 확인 대기'):'뉴스레터 메일 구독'})); });
    try{ ROLEP=null; const r=await myRole(); if(r) parts.push(el('div',{class:'done mt'},ROLE[r]+' 계정. ',el('a',{href:P+'desk/',class:'linkbtn',text:'집필실'}),
      can.edit(r)?' · ':null,can.edit(r)?el('a',{href:P+'board/',class:'linkbtn',text:'편집부'}):null,can.chief(r)?' · ':null,can.chief(r)?el('a',{href:P+'admin/',class:'linkbtn',text:'편집장실'}):null)); staffLinks(); }catch(e){}
    const out=el('button',{class:'btn l',type:'button',text:'로그아웃',on:{click:()=>{ S.clear(); bar(); q.delete('tab'); render(); }}});
    const pw=el('button',{class:'linkbtn',type:'button',text:'비밀번호 변경',on:{click:()=>root.querySelector('.danger').replaceChildren(changePw(s,box))}});
    const del=el('button',{class:'linkbtn',type:'button',text:'계정 삭제',on:{click:()=>confirmDelete()}});
    function confirmDelete(){
      const yes=el('button',{class:'btn k',type:'button',text:'삭제'}), no=el('button',{class:'btn l',type:'button',text:'취소',on:{click:()=>render()}});
      yes.onclick=async()=>{
        busy(yes,true,'삭제 중…');
        try{ const t=await fresh(); if(!t) throw err('SIGNED_OUT'); await API.forget(t); await API.remove(t); S.clear(); bar();
             root.replaceChildren(el('p',{class:'done',text:'계정 삭제 완료. 아이디, 열람 기록, 책갈피, 댓글, 구독 정보가 지워졌습니다.'})); }
        catch(x){ busy(yes,false); msg(box,x.code==='CREDENTIAL_TOO_OLD_LOGIN_AGAIN'||x.code==='SIGNED_OUT'?'다시 로그인한 뒤 삭제하십시오.':say(x),'err'); }
      };
      root.querySelector('.danger').replaceChildren(el('p',{text:'아이디, 열람 기록, 책갈피, 댓글, 구독 정보가 즉시 지워지며 복구할 수 없습니다.'}),el('div',{class:'btns'},yes,no));
    }
    parts.push(el('div',{class:'acctrow'},out,pw,del),el('div',{class:'danger'}),box,
      el('p',{class:'small mt uid'},'계정 번호 ',el('code',{text:s.uid})));
    root.replaceChildren(...parts);
  }
  render();
}

// ---------------------------------------------------------------- the editors' page: reading codes and permissions
function admin(){
  const root=$('#admin'); if(!root) return;
  if(!API){ root.replaceChildren(el('p',{class:'done',text:MSG.NO_SERVICE})); return; }
  let skew=0, timer=null;                               // server time minus this computer's time, from each write
  const now=()=>Date.now()+skew;
  (async()=>{
    let s=null; try{ s=await fresh(); }catch(e){}
    if(!s){ location.href=accountURL('admin'); return; }
    let ok=false; try{ ok=await API.isAdmin(s); }catch(e){}
    if(!ok){ root.replaceChildren(el('p',{class:'done',text:'편집장 전용.'}),el('p',{class:'small mt'},'편집장 계정 등록: Firebase 콘솔 admins 컬렉션에 이 계정 번호로 문서 생성: ',el('code',{text:s.uid}))); return; }
    const big=el('p',{class:'bigcode','aria-live':'polite'}), left=el('p',{class:'left'}), cbox=el('p',{class:'msg','aria-live':'polite'});
    const make=el('button',{class:'btn k',type:'button',text:'코드 발급'});
    const live=el('ul',{class:'codes'});
    const drop=el('button',{class:'btn l sm',type:'button',text:'폐기'}), nowBox=el('div',{class:'codenow'});
    let shown=null;
    function tick(){
      if(shown){ const r=shown.at+CODE_MIN*60e3-now(), dead=shown.gone||r<=0;
        left.textContent=shown.gone?'폐기됨.':r>0?'남은 시간 '+mmss(r):'만료.';
        big.classList.toggle('dead',dead); drop.hidden=dead; }
      for(const li of live.children){ const r=+li.dataset.at+CODE_MIN*60e3-now(); li.querySelector('.t').textContent=r>0?mmss(r):'만료'; li.classList.toggle('dead',r<=0); }
    }
    async function loadCodes(){
      const t=await fresh(); const all=await API.codes(t);
      const old=all.filter(c=>now()-c.at>CODE_MIN*60e3+5*60e3);       // long dead: tidy them away
      for(const c of old) API.delCode(t,c.id).catch(()=>{});
      live.replaceChildren(...all.filter(c=>now()-c.at<=CODE_MIN*60e3).sort((a,b)=>b.at-a.at).map(c=>el('li',{'data-at':String(c.at)},
        el('b',{text:pretty(c.id)}),el('span',{class:'t'}),el('button',{class:'btn l sm',type:'button',text:'폐기','aria-label':pretty(c.id)+' 코드 폐기',on:{click:e=>removeCode(c.id,e.currentTarget)}}))));
      tick();
    }
    async function removeCode(code,btn){                 // a deleted code opens nothing from now on (a tab already open with it reads on)
      busy(btn,true,'폐기 중…'); msg(cbox,'');
      try{ const t=await fresh(); await API.delCode(t,code); if(shown&&shown.code===code) shown.gone=true;
           await loadCodes(); msg(cbox,pretty(code)+' 폐기.','ok'); }
      catch(x){ busy(btn,false); msg(cbox,'폐기 실패. '+say(x),'err'); }
    }
    drop.onclick=()=>shown&&removeCode(shown.code,drop);
    make.onclick=async()=>{
      busy(make,true,'발급 중…'); msg(cbox,'');
      try{
        const t=await fresh(); let code, at;
        for(let i=0;i<4;i++){
          const r=crypto.getRandomValues(new Uint32Array(8)); code=Array.from(r,x=>ALPHA[x%ALPHA.length]).join('');
          try{ const sent=Date.now(); at=await API.newCode(t,code); skew=at-(sent+Date.now())/2; break; }catch(e){ if(!/EXIST|PRECONDITION/.test(e.code||'')||i===3) throw e; }
        }
        shown={code,at}; big.textContent=pretty(code); nowBox.replaceChildren(big,el('div',{},left),drop); await loadCodes();
      }catch(x){ msg(cbox,'발급 실패. '+say(x),'err'); }
      finally{ busy(make,false); }
    };
    clearInterval(timer); timer=setInterval(tick,1000);

    // permissions
    const filter=el('input',{type:'search',placeholder:'아이디 검색',class:'find','aria-label':'아이디 검색'});
    const tbl=el('tbody'), pbox=el('p',{class:'msg','aria-live':'polite'}), sum=el('p',{class:'small'});
    let users=[], grants=new Set(), roles={};
    function rows(){
      const f=filter.value.trim().toLowerCase(), cnt=k=>Object.values(roles).filter(x=>x===k).length; sum.textContent='회원 '+users.length+' · 집필원 '+cnt('writer')+' · 편집원 '+cnt('editor');
      tbl.replaceChildren(...users.filter(u=>!f||idOf(u.email).includes(f)).map(u=>{
        const on=grants.has(u.id);
        if(u.id===s.uid) return el('tr',{},el('td',{text:idOf(u.email)}),el('td',{text:u.at?new Date(u.at).toLocaleDateString('ko-KR'):''}),el('td',{text:'편집장(이 계정)'}),el('td',{text:'상시 열람'}),el('td',{}));
        const b=el('button',{class:'btn '+(on?'l':'k')+' sm',type:'button',text:on?'권한 회수':'권한 부여'});
        b.onclick=async()=>{ busy(b,true); try{ const t=await fresh(); if(on) await API.revoke(t,u.id); else await API.grant(t,u.id);
          on?grants.delete(u.id):grants.add(u.id); msg(pbox,idOf(u.email||u.id)+(on?': 권한 회수.':': 권한 부여.'),'ok'); rows(); }
          catch(x){ busy(b,false); msg(pbox,say(x),'err'); } };
        const sel=el('select',{'aria-label':idOf(u.email)+' 역할'},...[['','독자'],['writer','집필원'],['editor','편집원']].map(([v,t])=>el('option',{value:v,selected:(roles[u.id]||'')===v,text:t})));
        sel.onchange=async()=>{ sel.disabled=true; const v=sel.value;
          try{ const t=await fresh(); if(v) await API.setRole(t,u.id,v); else await API.delRole(t,u.id); if(v) roles[u.id]=v; else delete roles[u.id]; msg(pbox,idOf(u.email||u.id)+': '+(v?ROLE[v]:'독자')+'.','ok'); rows(); }
          catch(x){ sel.disabled=false; sel.value=roles[u.id]||''; msg(pbox,x.code==='PERMISSION_DENIED'?'역할 규칙 미게시(Firestore 규칙 게시 필요).':say(x),'err'); } };
        return el('tr',{},el('td',{text:idOf(u.email)||'(아이디 없음)'}),el('td',{text:u.at?new Date(u.at).toLocaleDateString('ko-KR'):''}),el('td',{},sel),
                  el('td',{text:roles[u.id]?'상시 열람(역할)':on?'상시 열람':'코드 필요'}),el('td',{},roles[u.id]?null:b));
      }));
    }
    async function loadUsers(){
      const t=await fresh(); const [u,g,ro]=await Promise.all([API.users(t),API.grants(t),API.roles?API.roles(t).catch(()=>[]):[]]);
      users=u.sort((a,b)=>(b.at||0)-(a.at||0)); grants=new Set(g.map(x=>x.id)); roles={}; for(const x of ro) roles[x.id]=x.r; rows();
    }
    filter.oninput=rows;
    root.replaceChildren(
      el('section',{class:'adm'},el('h2',{text:'열람 코드'}),
        el('p',{class:'small',text:'무작위 코드. 발급 후 5분간 유효하며 여러 명이 함께 쓸 수 있습니다. 만료·폐기 뒤에도 이미 연 창은 닫을 때까지 열려 있습니다.'}),
        make,nowBox,cbox,el('h3',{text:'유효한 코드'}),live),
      el('section',{class:'adm'},el('h2',{text:'회원·역할'}),
        el('p',{class:'small',text:'집필원은 글을 쓰고 제출, 편집원은 검토·발행·댓글 관리. 역할이나 열람 권한이 있는 계정은 코드 없이 열람합니다. 가입순.'}),sum,
        filter,el('div',{class:'scroll'},el('table',{class:'users'},el('thead',{},el('tr',{},el('th',{text:'아이디'}),el('th',{text:'가입'}),el('th',{text:'역할'}),el('th',{text:'열람'}),el('th',{}))),tbl)),pbox));
    try{ await Promise.all([loadCodes(),loadUsers()]); }catch(x){ msg(pbox,'목록 수신 실패. '+say(x),'err'); }
    // the line of notice, and the way to the editors' room
    const nt=el('input',{type:'text',maxlength:'120',placeholder:'공지 한 줄(비우면 내림)','aria-label':'공지'}), nu=el('input',{type:'text',maxlength:'200',placeholder:'누르면 갈 주소(선택)','aria-label':'공지 주소'});
    const nb=el('button',{class:'btn k',type:'button',text:'공지 저장'}), nbox=el('p',{class:'msg','aria-live':'polite'});
    if(API.notice){ API.notice().then(n=>{ if(n){ nt.value=n.t||''; nu.value=n.u||''; } }).catch(()=>{});
      nb.onclick=async()=>{ busy(nb,true); try{ await API.setNotice(await fresh(),nt.value.trim(),nu.value.trim()); try{ sessionStorage.removeItem('litera.notice'); sessionStorage.removeItem('litera.notice.x'); }catch(e){} msg(nbox,nt.value.trim()?'공지 게시.':'공지 내림.','ok'); }
        catch(x){ msg(nbox,x.code==='PERMISSION_DENIED'?'공지 규칙 미게시(Firestore 규칙 게시 필요).':say(x),'err'); } finally{ busy(nb,false); } };
      root.append(el('section',{class:'adm'},el('h2',{text:'공지'}),el('p',{class:'small',text:'모든 쪽 위에 한 줄로 보입니다.'}),nt,nu,el('div',{class:'btns mt'},nb),nbox)); }
    root.append(el('p',{class:'small mt'},'글·댓글 관리: ',el('a',{class:'linkbtn',href:P+'board/',text:'편집부'}),' · ',el('a',{class:'linkbtn',href:P+'desk/',text:'집필실'})));
  })();
}

// ---------------------------------------------------------------- the old one-page reader lived at this address: let its worker go
function retireOldWorker(){
  if(!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.getRegistrations().then(rs=>rs.forEach(r=>{ if(new URL(r.scope).pathname===P) r.update().catch(()=>{}); })).catch(()=>{});
}

// ---------------------------------------------------------------- light or dark: the device's setting unless the reader turns it
function themeSwitch(){
  const b=$('.theme'); if(!b) return;
  const root=document.documentElement, mq=window.matchMedia?matchMedia('(prefers-color-scheme: dark)'):null;
  const cur=()=>root.getAttribute('data-theme')||(mq&&mq.matches?'dark':'light');
  function show(){
    const d=cur()==='dark'; b.setAttribute('aria-label',d?'밝은 화면':'어두운 화면'); b.title=b.getAttribute('aria-label');
    for(const m of document.querySelectorAll('meta[name=theme-color]')) m.setAttribute('content',d?'#1c1d1c':'#ffffff');
  }
  b.addEventListener('click',()=>{
    const next=cur()==='dark'?'light':'dark';
    if(mq&&(next==='dark')===mq.matches){ root.removeAttribute('data-theme'); LS.del('litera.theme'); }   // the same as the device: follow it again
    else{ root.setAttribute('data-theme',next); LS.set('litera.theme',next); }
    show();
  });
  if(mq&&mq.addEventListener) mq.addEventListener('change',show);
  show();
}

// ---------------------------------------------------------------- what anyone may know of every piece (title, part, a line, its picture)
let IDXP=null;
function getIdx(){ if(!IDXP) IDXP=fetch(C.idx).then(r=>{ if(!r.ok) throw err('HTTP_'+r.status); return r.json(); }).catch(e=>{ IDXP=null; throw e; }); return IDXP; }
function picOf(p,big){
  if(p.p) return el('div',{class:'pic'},el('img',{src:big&&p.P?p.P:p.p,alt:'',width:p.w,height:p.h,loading:'lazy',decoding:'async'}));
  return el('div',{class:'pic cov'},el('img',{src:C.cover,alt:'리테라 1호 표지',loading:'lazy',decoding:'async'}));
}
function row(p,extra){ return el('li',{},el('a',{href:P+'a/'+p.id+'/'},el('p',{class:'act',text:p.an+(p.m?' · '+p.m+'분':'')}),el('h3',{class:'hl',text:p.t}),el('p',{class:'ex',text:p.d||p.x})),extra||null); }

// ---------------------------------------------------------------- the front page
function book3d(){                                     // the book on its ground: it turns slowly by itself, follows a drag, and goes on turning from where it was left
  const box=$('.bookbox'), b=$('.b3'); if(!box||!b) return;
  const RM=!!(window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches);
  const SPIN=-0.012;                                    // degrees a millisecond: one turn in half a minute (still for readers who ask for less motion)
  let ry=RM?-34:-24, rx=6, v=RM?0:SPIN, drag=null, seen=true, raf=0, last=0;
  const draw=()=>{ b.style.transform='rotateX('+rx.toFixed(2)+'deg) rotateY('+ry.toFixed(2)+'deg)'; };
  function frame(t){
    raf=0; if(!seen||document.hidden){ last=0; return; }
    const dt=last?Math.min(48,t-last):16; last=t;
    if(!drag){ ry+=v*dt; if(!RM) v+=(SPIN*(v<0||Math.abs(v)<0.004?1:-1)-v)*Math.min(1,dt*0.0016); else v*=0.92; rx+=(6-rx)*Math.min(1,dt*0.0012); }
    draw(); if(!RM||drag||Math.abs(v)>0.0005) raf=requestAnimationFrame(frame);
  }
  const go=()=>{ if(!raf){ last=0; raf=requestAnimationFrame(frame); } };
  box.addEventListener('pointerdown',e=>{ if(e.pointerType==='mouse'&&e.button!==0) return;
    drag={id:e.pointerId,x:e.clientX,y:e.clientY,ry,rx,lx:e.clientX,lt:performance.now()}; v=0; box.classList.add('drag'); try{ box.setPointerCapture(e.pointerId); }catch(_){} go(); });
  box.addEventListener('pointermove',e=>{ if(!drag||e.pointerId!==drag.id) return; const now=performance.now();
    ry=drag.ry+(e.clientX-drag.x)*0.45; rx=Math.max(-26,Math.min(30,drag.rx-(e.clientY-drag.y)*0.22));
    v=(e.clientX-drag.lx)*0.45/Math.max(8,now-drag.lt); drag.lx=e.clientX; drag.lt=now; });
  const end=e=>{ if(!drag||e.pointerId!==drag.id) return; drag=null; box.classList.remove('drag'); v=Math.max(-0.5,Math.min(0.5,v)); go(); };
  box.addEventListener('pointerup',end); box.addEventListener('pointercancel',end);
  box.addEventListener('keydown',e=>{ if(e.key==='ArrowLeft'){ ry-=20; v=-Math.abs(SPIN); e.preventDefault(); draw(); go(); } else if(e.key==='ArrowRight'){ ry+=20; v=Math.abs(SPIN); e.preventDefault(); draw(); go(); } });
  if('IntersectionObserver' in window) new IntersectionObserver(es=>{ seen=es[0].isIntersecting; if(seen) go(); }).observe(box);
  document.addEventListener('visibilitychange',()=>{ if(!document.hidden) go(); });
  draw(); if(!RM) go();
}
let MAILP=null;
function mailOn(){ if(!MAILP) MAILP=fetch(P+'letter/data/mail.json',{cache:'no-cache'}).then(r=>r.ok?r.json():{}).then(j=>j&&j.on?j:{on:false}).catch(()=>({on:false})); return MAILP; }
async function home(){
  if(!$('.stage')) return;
  book3d();
  mailOn().then(m=>{ if(m.on) for(const e of $$('.mailon')) e.hidden=false; });
  const lucky=$('#lucky'); if(lucky) lucky.addEventListener('click',async()=>{ try{ const all=await getIdx(), seen=new Set(Seen.ids()), pool=all.filter(p=>!seen.has(p.id)), from=pool.length?pool:all;
      location.href=P+'a/'+from[Math.floor(Math.random()*from.length)].id+'/'; }catch(e){ location.href=P+'issues/1/'; } });
  const hist=Seen.hist(), res=$('.resume');
  if(res&&hist.length) res.replaceChildren('이어 읽기 ',el('a',{class:'lnk',href:P+'a/'+hist[0].id+'/',text:hist[0].t}));
  const box=$('#todaybox');
  let all=null; try{ all=await getIdx(); }catch(e){}
  if(box){
    if(all){
      const pool=all.filter(p=>p.p), n=pool.length, day=Math.floor((Date.now()+9*3600e3)/864e5);   // the same three for everyone on a day (Korean time)
      const pick=[]; for(const k of [day*7,day*13+5,day*29+11]){ let i=((k%n)+n)%n; while(pick.includes(pool[i])) i=(i+1)%n; pick.push(pool[i]); }
      const [a,b2,c]=pick, meta=p=>p.an+(p.m?' · '+p.m+'분':'');
      box.replaceChildren(
        el('div',{class:'today'},el('a',{href:P+'a/'+a.id+'/'},picOf(a,true)),
          el('div',{},el('p',{class:'kick',text:meta(a)}),el('h3',{},el('a',{class:'hl',href:P+'a/'+a.id+'/',text:a.t})),el('p',{class:'ex',text:a.x}),el('a',{class:'btn l',href:P+'a/'+a.id+'/',text:'읽기'}))),
        el('div',{class:'pair'},...[b2,c].map(p=>el('a',{href:P+'a/'+p.id+'/'},picOf(p),el('div',{},el('p',{class:'kick',text:meta(p)}),el('h3',{class:'hl',text:p.t}),el('p',{class:'ex',text:p.x}))))));
    } else box.replaceChildren(el('p',{class:'small'},el('a',{class:'lnk',href:P+'issues/1/',text:'차례'})));
  }
  const rec=$('#recent');
  if(rec&&all&&hist.length>1){ const by={}; for(const p of all) by[p.id]=p; const ps=hist.slice(0,4).map(h=>by[h.id]).filter(Boolean);
    if(ps.length){ $('#recentl').replaceChildren(...ps.map(p=>row(p))); $('#readn').textContent=all.length+'편 중 '+Seen.ids().filter(i=>by[i]).length+'편 열람'; rec.hidden=false; } }
  const sb=$('#shelfbox');
  if(sb){ try{ const L=await shelf(); if(L.length) sb.replaceChildren(...L.slice(0,4).map(srow)); else sb.replaceChildren(el('li',{class:'small',text:'준비 중.'})); }catch(e){} }
  const lc=$('#lcard');
  if(lc){ try{ const L=await letters(); if(L.length){ const it=await letterOf(L[0].d);
      lc.replaceChildren(el('p',{class:'d',text:dots(it.d)}),el('h3',{},el('a',{class:'hl',href:P+'letter/?d='+it.d,text:it.title})),
        el('ul',{},...((it.press&&it.press.length?it.press.map(n=>n.line):(it.news||[]).map(n=>n.t)).slice(0,4).map(t=>el('li',{text:t})))),el('a',{class:'btn l',href:P+'letter/?d='+it.d,text:'읽기'})); }
      else lc.replaceChildren(el('p',{class:'small',text:'첫 호 준비 중.'})); }catch(e){} }
}

// ---------------------------------------------------------------- bookmarks
async function saved(){
  const root=$('#saved'); if(!root) return;
  let s=null; try{ s=await fresh(); }catch(e){ s=S.get(); }
  if(!s||!API||!API.marks){ signedOut(); root.replaceChildren(el('p',{class:'done',text:'책갈피: 로그인 필요. 계정에 저장되어 어느 기기에서든 보입니다.'}),
    el('div',{class:'btns mt'},el('a',{class:'btn k',href:accountURL('saved'),text:'로그인'}),el('a',{class:'btn l',href:accountURL('saved','join'),text:'회원가입'}))); return; }
  root.replaceChildren(el('p',{class:'small',text:'불러오는 중…'}));
  try{
    const [ids,all]=await Promise.all([Marks.get(),getIdx()]); const by={}; for(const p of all) by[p.id]=p;
    try{ for(const p of await shelf()) by['s-'+p.id]=Object.assign({shelf:true},p); }catch(e){}
    const list=el('ul',{class:'list'});
    const draw=cur=>{ const ps=cur.map(i=>by[i]&&[i,by[i]]).filter(Boolean);
      if(!ps.length){ root.replaceChildren(el('p',{class:'done',text:'책갈피 없음. 글 제목 아래의 책갈피 단추로 추가합니다.'}),el('div',{class:'btns mt'},el('a',{class:'btn l',href:P+'issues/1/',text:'차례'}))); return; }
      list.replaceChildren(...ps.map(([k,p])=>{ const off=el('button',{class:'linkbtn',type:'button',text:'해제',on:{click:async e=>{ e.currentTarget.disabled=true; try{ await Marks.toggle(k); draw(await Marks.get()); }catch(x){ toast('해제 실패. '+say(x)); } }}});
        if(p.shelf){ const li=srow(p); li.append(off); return li; } return row(p,off); }));
      root.replaceChildren(el('p',{class:'small',text:ps.length+'편'}),list); };
    draw(ids||[]);
  }catch(e){ root.replaceChildren(el('p',{class:'msg err',text:e.code==='PERMISSION_DENIED'?'책갈피 준비 중.':'책갈피 수신 실패. '+say(e)})); }
}

// ---------------------------------------------------------------- search: titles, the lines under them, the first lines
async function search(){
  const q=$('#q'), out=$('#results'), n=$('#qn'), fl=$('#filters'); if(!q||!out) return;
  let all=[]; try{ all=await getIdx(); }catch(e){ n.textContent='목록 수신 실패.'; return; }
  const hay=all.map(p=>(p.t+' '+(p.d||'')+' '+p.x+' '+p.an).toLowerCase()), seen=new Set(Seen.ids());
  const sp=new URLSearchParams(location.search), F={m:sp.get('m')||'',pic:sp.get('pic')||'',new:sp.get('new')||'',a:sp.get('a')||''};
  function run(){
    const terms=q.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if(fl) for(const b of fl.children) b.setAttribute('aria-pressed',String(F[b.dataset.k]===b.dataset.v));
    const any=terms.length||F.m||F.pic||F.new||F.a;
    const u=new URLSearchParams(); if(terms.length) u.set('q',q.value.trim()); for(const k in F) if(F[k]) u.set(k,F[k]);
    try{ history.replaceState(null,'',u.toString()?'?'+u:location.pathname); }catch(e){}
    if(!any){ out.replaceChildren(); n.textContent='글 '+all.length+'편. 제목·덱·첫 문장에서 찾습니다.'; return; }
    const hit=all.filter((p,i)=>terms.every(t=>hay[i].includes(t))&&(!F.m||(p.m||99)<=+F.m)&&(!F.pic||p.p)&&(!F.new||!seen.has(p.id))&&(!F.a||p.a===F.a));
    n.textContent=hit.length?hit.length+'편':'결과 없음.'+(terms.length?' 본문 속 낱말은 검색되지 않습니다.':'');
    out.replaceChildren(...hit.map(p=>row(p))); Seen.mark(out);
  }
  if(fl) fl.addEventListener('click',e=>{ const b=e.target.closest('button'); if(!b) return; F[b.dataset.k]=F[b.dataset.k]===b.dataset.v?'':b.dataset.v; run(); });
  const init=sp.get('q'); if(init) q.value=init;
  q.addEventListener('input',run); run(); if(!('ontouchstart' in window)) q.focus();
}

// ---------------------------------------------------------------- the newsletter: made each week by the site's own workflow (letter/data/*.json)
let LETP=null;
const dots=d=>{ const m=/^(\d{4})-(\d\d)-(\d\d)$/.exec(d||''); return m?m[1]+'. '+(+m[2])+'. '+(+m[3])+'.':String(d||''); };
function letters(){ if(!LETP) LETP=fetch(P+'letter/data/index.json',{cache:'no-cache'}).then(r=>r.ok?r.json():[]).then(j=>Array.isArray(j)?j:[]).catch(()=>[]); return LETP; }
function letterOf(d){ return fetch(P+'letter/data/'+d+'.json',{cache:'no-cache'}).then(r=>{ if(!r.ok) throw err('HTTP_'+r.status); return r.json(); }); }
async function subBox(){                               // the newsletter by mail: for members, only while the mailbox really works
  const box=$('#sub'); if(!box||!API||!API.sub) return;
  const m=await mailOn(); if(!m.on) return;
  let s=null; try{ s=await fresh(); }catch(e){ s=S.get(); }
  const note=el('p',{class:'msg','aria-live':'polite'}), DAY={sun:'일요일',mon:'월요일'};
  const head=el('h2',{text:'이메일 구독'});
  if(!s){ box.replaceChildren(head,el('p',{class:'small',text:'회원 전용. 매주 일요일 또는 월요일 아침 발송.'}),
      el('div',{class:'btns'},el('a',{class:'btn k',href:accountURL('letter'),text:'로그인'}),el('a',{class:'btn l',href:accountURL('letter','join'),text:'회원가입'}))); box.hidden=false; return; }
  async function draw(flash){
    let u=null; try{ u=await API.sub(s); }catch(e){ if(e.code==='PERMISSION_DENIED'){ box.hidden=true; return; } }
    if(u&&u.off) u=null;
    const days=(cur,name)=>el('span',{class:'days',role:'radiogroup','aria-label':'수신 요일'},...['sun','mon'].map(d=>el('label',{},el('input',{type:'radio',name:name,value:d,checked:d===cur}),DAY[d])));
    if(!u){
      const mail=el('input',{type:'email',id:'submail',autocomplete:'email',placeholder:'name@example.com',maxlength:'120',required:true}), agree=el('input',{type:'checkbox',id:'subok'});
      const go=el('button',{class:'btn k',type:'submit',text:'구독 신청'});
      const f=el('form',{novalidate:true},el('label',{for:'submail',text:'이메일 주소'}),mail,el('p',{class:'row'},el('span',{class:'small',text:'수신 요일'}),days('sun','subday')),
        el('label',{class:'chk',for:'subok'},agree,el('span',{},'만 14세 이상이며, 뉴스레터 발송을 위한 이메일 주소 수집에 동의합니다(',el('a',{class:'lnk',href:P+'privacy/',text:'개인정보 안내'}),').')),go);
      f.addEventListener('submit',async e=>{ e.preventDefault(); const v=mail.value.trim();
        if(!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(v)||v.length>120){ msg(note,'이메일 주소를 확인하십시오.','err'); return; }
        if(!agree.checked){ msg(note,'동의가 필요합니다.','err'); return; }
        busy(go,true,'신청 중…');
        try{ s=await fresh(); await API.setSub(s,v,f.querySelector('input[name=subday]:checked').value); draw('확인 메일을 보냅니다(보통 3시간 안에 도착). 메일의 ‘수신 확인’을 눌러야 발송이 시작됩니다.'); }
        catch(x){ busy(go,false); msg(note,x.code==='PERMISSION_DENIED'?'구독 준비 중입니다.':'신청 실패. '+say(x),'err'); } });
      box.replaceChildren(head,el('p',{class:'small',text:'발신: '+(m.from||'')+'. 매주 일요일 또는 월요일 아침.'}),f,note);
    } else {
      const stop=el('button',{class:'linkbtn',type:'button',text:u.ok?'구독 해지':'신청 취소'});
      stop.onclick=async()=>{ stop.disabled=true; try{ s=await fresh(); await API.delSub(s); draw(u.ok?'구독 해지 완료.':'신청 취소 완료.'); }catch(x){ stop.disabled=false; msg(note,'실패. '+say(x),'err'); } };
      const dz=days(u.day,'subday2');
      dz.addEventListener('change',async e=>{ if(!u.ok){ try{ s=await fresh(); await API.setSub(s,u.email,e.target.value); msg(note,'요일 변경. 확인 메일을 다시 보냅니다.','ok'); }catch(x){ msg(note,'변경 실패. '+say(x),'err'); } return; }
        try{ s=await fresh(); await API.subDay(s,e.target.value); msg(note,DAY[e.target.value]+' 수신으로 변경.','ok'); }catch(x){ msg(note,'변경 실패. '+say(x),'err'); } });
      box.replaceChildren(head,el('p',{class:'who',text:u.email}),el('p',{class:'small',text:u.ok?'구독 중.':'확인 대기: 메일의 ‘수신 확인’을 누르십시오(메일은 보통 3시간 안에 도착).'}),
        el('p',{class:'row'},el('span',{class:'small',text:'수신 요일'}),dz,stop),note);
    }
    if(flash) msg(note,flash,'ok'); box.hidden=false;
  }
  draw();
}
async function subAct(){                               // the pages a mail's links open: confirm, or stop (no sign-in: the token is the proof)
  const box=$('#subact'); if(!box) return;
  const q=new URLSearchParams(location.search), u=q.get('u')||'', t=q.get('t')||'', act=box.dataset.act;
  const done=(text,ok)=>box.replaceChildren(el('p',{class:ok?'done':'msg err',text}),el('div',{class:'btns mt'},el('a',{class:'btn l',href:P+'letter/',text:'뉴스레터'})));
  if(!API||!API.subToken||!/^[\w-]{6,128}$/.test(u)||!/^[a-z0-9]{24,64}$/.test(t)){ done('잘못된 링크입니다.'); return; }
  try{ await API.subToken(u,t,act); done(act==='ok'?'수신 확인 완료. 다음 호부터 발송합니다.':'수신 거부 완료. 더 보내지 않습니다.',true); }
  catch(e){ done(e.code==='NETWORK'?MSG.NETWORK:'만료되었거나 이미 처리된 링크입니다.'); }
}
async function letter(){
  const root=$('#letter'), arch=$('#letters'); if(!root) return;
  subBox();
  const L=await letters();
  if(!L.length){ root.replaceChildren(el('p',{class:'done',text:'첫 호 준비 중.'})); return; }
  const want=new URLSearchParams(location.search).get('d'), d=(L.find(x=>x.d===want)||L[0]).d;
  const ext=(u,t,cls)=>el('a',{href:u,rel:'noopener',target:'_blank',text:t,class:cls||null});
  try{
    const it=await letterOf(d), parts=[el('p',{class:'d',text:dots(it.d)}),el('h2',{text:it.title})];
    if(it.hello) parts.push(el('p',{class:'hello',text:it.hello}));
    if(it.art&&it.art.img){ const a=it.art;
      parts.push(el('section',{},el('h3',{text:'그림'}),el('figure',{},el('img',{src:P+'letter/data/'+a.img,alt:a.title||'',loading:'lazy'}),
        el('figcaption',{},[a.artist,a.title,a.date].filter(Boolean).join(', ')+'. '+(a.facts?a.facts+'. ':'')+(a.credit||''),a.url?' ':null,a.url?ext(a.url,'소장처','lnk'):null)))); }
    const meta=n=>[n.src,dots(n.d),n.when?'일정 '+n.when:null,n.ai?'AI 요약':null].filter(Boolean).join(' · ');
    if(it.press&&it.press.length) parts.push(el('section',{},el('h3',{text:'뉴스'}),el('ul',{class:'press'},...it.press.map(n=>el('li',{},el('p',{class:'pl',text:n.line}),
        el('p',{class:'src'},n.n+'곳 보도 · ',...n.links.flatMap((l,i)=>[i?' · ':null,ext(l.u,l.p,'lnk')]),n.ai?' · AI 정리':null))))));
    if(it.book) parts.push(el('section',{class:'bookpk'},el('h3',{text:'책'}),el('h4',{},el('a',{class:'hl dyn',href:postURL(it.book.id),text:it.book.t})),el('p',{class:'src',text:it.book.w||''}),
        it.book.q?el('blockquote',{},el('p',{text:it.book.q})):null,el('p',{text:it.book.x||''}),el('a',{class:'btn l',href:postURL(it.book.id),text:'계속 읽기'})));
    if(it.news&&it.news.length) parts.push(el('section',{},el('h3',{text:'공공 소식'}),el('ul',{class:'news'},...it.news.map((n,i)=>el('li',{class:i?null:'lead'},
        ext(n.url,n.t),n.s?el('p',{text:n.s}):null,el('p',{class:'src',text:meta(n)}))))));
    if(it.more&&it.more.length) parts.push(el('section',{},el('h3',{text:'단신'}),el('ul',{class:'brief'},...it.more.map(n=>el('li',{},ext(n.url,n.t),el('span',{text:n.src}))))));
    if(it.dates&&it.dates.length) parts.push(el('section',{},el('h3',{text:'일정'}),el('ul',{class:'dates'},...it.dates.map(n=>el('li',{},el('span',{class:'w',text:n.when}),ext(n.url,n.t),el('span',{text:n.src}))))));
    if(it.num) parts.push(el('section',{},el('h3',{text:'숫자'}),el('div',{class:'num'},el('p',{class:'n',text:it.num.n}),el('p',{},ext(it.num.url,it.num.t),el('span',{text:it.num.src})))));
    const picks=it.picks||(it.pick?[it.pick]:[]);
    if(picks.length) parts.push(el('section',{class:'pick'},el('h3',{text:'리테라 1호'}),...picks.map(p=>el('div',{class:'pk'},
        p.p?el('a',{href:P+'a/'+p.id+'/',class:'pic'},el('img',{src:p.p,alt:'',loading:'lazy'})):null,
        el('div',{},el('h4',{},el('a',{class:'hl',href:P+'a/'+p.id+'/',text:p.t})),el('p',{text:p.x}),el('a',{class:'btn l',href:P+'a/'+p.id+'/',text:'읽기'}))))));
    parts.push(el('p',{class:'fine',text:it.fine||''}));
    const scored=(it.news||[]).concat(it.more||[]).filter(n=>n.sc);
    const pscored=(it.press||[]).filter(n=>n.sc);
    if(scored.length||pscored.length){ const K2=[['interest','보도',35],['lasting','지속',10],['topic','주제',25],['reader','독자',15],['timing','시의',15]], K=[['topic','주제',25],['reader','독자',15],['timing','시의',20],['scale','규모',10],['interest','관심도',20],['detail','구체성',10]];
      const tb=(name,KK,rows,tt)=>rows.length?el('table',{},el('thead',{},el('tr',{},el('th',{text:name}),...KK.map(k=>el('th',{text:k[1]+' '+k[2]})),el('th',{text:'합계 100'}))),
        el('tbody',{},...rows.map(n=>el('tr',{},el('td',{text:tt(n)}),...KK.map(k=>el('td',{text:String(n.sc[k[0]]??'')})),el('td',{text:String(n.sc.total??'')}))))):null;
      parts.push(el('details',{class:'method'},el('summary',{text:'선정 점수'}),el('div',{class:'scroll'},tb('뉴스',K2,pscored,n=>n.line),tb('공공 소식',K,scored,n=>n.t)))); }
    root.replaceChildren(el('article',{class:'letter'},...parts)); document.title=it.title+' — LITERA';
  }catch(e){ root.replaceChildren(el('p',{class:'msg err',text:'뉴스레터 수신 실패. 잠시 뒤 다시 시도하십시오.'})); }
  if(arch&&L.length>1) arch.replaceChildren(el('h2',{text:'지난 호'}),el('ul',{class:'larch'},...L.map(x=>el('li',{},el('a',{href:P+'letter/?d='+x.d},el('span',{class:'d',text:dots(x.d)}),el('span',{class:'t',text:x.t}))))));
}
function keys(){                                       // '/' goes to search (not while typing)
  addEventListener('keydown',e=>{ if(e.key!=='/'||e.ctrlKey||e.metaKey||e.altKey||/^(INPUT|TEXTAREA|SELECT)$/.test((e.target||{}).tagName||'')) return;
    e.preventDefault(); const q=$('#q'); if(q){ q.focus(); q.scrollIntoView({block:'center'}); } else quickSearch(); });
}

// ================================================================ roles: 집필원(집필실) · 편집원(편집부) · 편집장
const ROLE={chief:'편집장',editor:'편집원',writer:'집필원'};
const can={edit:r=>r==='editor'||r==='chief',chief:r=>r==='chief'};
const putIn=(box,...kids)=>box.replaceChildren(...kids.filter(k=>k!=null&&k!==false));       // (replaceChildren would write 'null')
let ROLEP=null;
function myRole(){                                     // '' | writer | editor | chief: asked once, kept ten minutes for the visit
  if(ROLEP) return ROLEP;
  ROLEP=(async()=>{
    let s=null; try{ s=await fresh(); }catch(e){} if(!s||!API||!API.role) return '';
    let c=null; try{ c=JSON.parse(sessionStorage.getItem('litera.role')||'null'); }catch(e){}
    if(c&&c.u===s.uid&&Date.now()-c.t<6e5) return c.r;
    let r=''; try{ r=await API.role(s); }catch(e){ return ''; }
    try{ sessionStorage.setItem('litera.role',JSON.stringify({u:s.uid,r,t:Date.now()})); }catch(e){}
    return r;
  })();
  return ROLEP;
}
function staffLinks(){                                 // the two rooms, in the bar, for those who work in them
  myRole().then(r=>{ const n=$('.top nav'); if(!r||!n||n.querySelector('.staff')) return;
    const here=location.pathname, a=(u,t)=>el('a',{class:'staff',href:P+u,text:t,'aria-current':here.startsWith(P+u)?'page':null});
    n.append(a('desk/','집필실')); if(can.edit(r)) n.append(a('board/','편집부')); });
}

// ================================================================ the shelf (서가): pieces written for the site
// Two stores. The pieces written ahead come with the site (shelf/stock.json; each has the day it appears). The pieces written on the
// site are in Firestore: 'posts' is the working copy (its writer and the editors see it), 'shelf' the copy that is out (anyone reads it;
// no account in it). A shelf piece with a stock piece's name replaces it (or takes it down: st 'gone').
const KINDS=['독서','수필','비평','기록'];
const ST={draft:'초안',sent:'검토 중',back:'반려',pub:'발행',gone:'내림'};
let SHELFP=null;
const dayOf=t=>new Date(t+9*3600e3).toISOString().slice(0,10);                 // a time -> its day in Korea
function blocksOf(text){                               // '## ' a small heading, '> ' a quoted line, the rest paragraphs (a blank line between)
  const out=[];
  for(const raw of String(text||'').replace(/\r/g,'').split(/\n{2,}/)){
    const t=raw.trim(); if(!t) continue;
    if(t.startsWith('## ')) out.push(['h',t.slice(3).trim()]);
    else if(t.startsWith('>')){ for(const l of t.split('\n')){ const x=l.replace(/^>\s?/,'').trim(); if(x) out.push(['q',x]); } }
    else out.push(['p',t.replace(/\s*\n\s*/g,' ')]);
  }
  return out;
}
const plainLen=b=>blocksOf(b).reduce((n,x)=>n+x[1].length,0);
const minsOf=b=>Math.max(1,Math.round(plainLen(b)/500));
function leadOf(b,n){ n=n||110; const p=blocksOf(b).find(x=>x[0]==='p'); const t=p?p[1]:''; return t.length<=n?t:t.slice(0,n).replace(/\s+\S*$/,'')+'…'; }
function renderBody(box,text,work){
  const out=[]; let q=[], first=true;
  const flush=()=>{ if(!q.length) return; out.push(el('blockquote',{},first&&work?el('p',{class:'src',text:work}):null,...q.map(t=>el('p',{text:t})))); q=[]; first=false; };
  const B=blocksOf(text); if(work&&(!B.length||B[0][0]!=='q')){ out.push(el('p',{class:'workline',text:work})); first=false; }
  for(const [k,t] of B){ if(k==='q'){ q.push(t); continue; } flush(); first=false; out.push(k==='h'?el('h2',{text:t}):el('p',{text:t})); }
  flush(); box.replaceChildren(...out);
}
function shelf(all){                                   // -> the pieces, newest first (all: also the ones whose day has not come, for the editors)
  if(!SHELFP) SHELFP=(async()=>{
    let stock=[]; try{ const r=await fetch(P+'shelf/stock.json',{cache:'no-cache'}); if(r.ok) stock=await r.json(); }catch(e){}
    let live=[]; if(API&&API.pubPosts){ try{ live=await API.pubPosts(); }catch(e){} }
    const by=new Map();
    for(const e of stock) by.set(e.id,{id:e.id,t:e.t,w:e.w||'',k:e.k||'독서',by:e.by||'',b:e.b||'',pa:Date.parse(e.at+'T00:00:00+09:00'),stock:true});
    for(const d of live){ const was=by.has(d.id); if(d.st==='gone'){ by.delete(d.id); continue; } if(d.st!=='pub') continue;
      by.set(d.id,{id:d.id,t:d.t||'',w:d.w||'',k:d.k||'수필',by:d.by||'',b:d.b||'',pa:d.pa||d.at||0,was}); }
    return [...by.values()].sort((a,b)=>b.pa-a.pa);
  })();
  return SHELFP.then(L=>all?L:L.filter(p=>p.pa<=Date.now()));
}
const postURL=id=>P+'shelf/p/?id='+encodeURIComponent(id);
function srow(p){ return el('li',{},el('a',{href:postURL(p.id)},
  el('p',{class:'act',text:[p.k,dots(dayOf(p.pa)),minsOf(p.b)+'분'].join(' · ')+(p.pa>Date.now()?' · 예약':'')}),el('h3',{class:'hl dyn',text:p.t}),el('p',{class:'ex',text:leadOf(p.b)}))); }
async function shelfPage(){
  const root=$('#shelf'); if(!root) return;
  const r=await myRole(); let L=[]; try{ L=await shelf(can.edit(r)); }catch(e){}
  let K=new URLSearchParams(location.search).get('k')||''; if(!KINDS.includes(K)) K='';
  const chips=el('p',{class:'chips'}), list=el('ul',{class:'list slist'}), n=el('p',{class:'small'});
  function draw(){
    chips.replaceChildren(...['',...KINDS].map(k=>el('button',{type:'button','aria-pressed':String(K===k),text:k||'전체',on:{click:()=>{ K=k; try{ history.replaceState(null,'',k?'?k='+encodeURIComponent(k):location.pathname); }catch(e){} draw(); }}})));
    const hit=L.filter(p=>!K||p.k===K); n.textContent=hit.length?hit.length+'편':'글 없음.'; list.replaceChildren(...hit.map(srow));
  }
  putIn(root,r?el('div',{class:'btns staffbar'},el('a',{class:'btn k sm',href:P+'desk/write/',text:'글 쓰기'}),el('a',{class:'btn l sm',href:P+'desk/',text:'집필실'}),can.edit(r)?el('a',{class:'btn l sm',href:P+'board/',text:'편집부'}):null):null,chips,n,list);
  draw();
}
async function postPage(){
  const root=$('#post'); if(!root) return;
  const id=new URLSearchParams(location.search).get('id')||'', r=await myRole();
  let L=[]; try{ L=await shelf(can.edit(r)); }catch(e){}
  let p=L.find(x=>x.id===id), draft=false;
  if(!p&&r&&API&&API.post&&/^[a-z0-9]{2,24}$/.test(id)){              // a piece not out yet: its writer and the editors may look
    try{ const d=await API.post(await fresh(),id); if(d&&d.st!=='gone'){ p={id,t:d.t||'',w:d.w||'',k:d.k||'수필',by:d.by||'',b:d.b||'',pa:d.pa||d.up||d.at||Date.now(),uid:d.uid,st:d.st}; draft=true; } }catch(e){}
  }
  if(!p){ root.replaceChildren(el('p',{class:'done',text:'없는 글입니다.'}),el('div',{class:'btns mt'},el('a',{class:'btn l',href:P+'shelf/',text:'서가'}))); return; }
  document.title=p.t+' — LITERA';
  const i=L.indexOf(p), older=i>=0?L[i+1]:null, newer=i>0?L[i-1]:null;
  const body=el('div',{class:'body'}); renderBody(body,p.b,p.w);
  const cm=el('section',{id:'cmts',class:'cmts',hidden:true});
  const sh=el('button',{class:'tool',type:'button',title:'공유'},icon('<path d="M12 15V4M8 8l4-4 4 4M5 12.5V20h14v-7.5"/>'),el('span',{text:'공유'}));
  const sm=el('button',{class:'tool',type:'button',title:'글자 작게','aria-label':'글자 작게',text:'가−'}), bg=el('button',{class:'tool',type:'button',title:'글자 크게','aria-label':'글자 크게',text:'가+'});
  const mk=el('button',{class:'tool',type:'button','aria-pressed':'false',title:'책갈피'},icon('<path d="M6.5 4h11v16l-5.5-3.8L6.5 20z"/>'),el('span',{text:'책갈피'})), MID='s-'+p.id;
  const setMk=on=>{ mk.setAttribute('aria-pressed',String(!!on)); mk.lastChild.textContent=on?'책갈피됨':'책갈피'; };
  Marks.get().then(ids=>{ if(ids) setMk(ids.includes(MID)); }).catch(()=>{});
  mk.onclick=async()=>{ if(!S.get()){ toast('책갈피: 로그인 필요.'); setTimeout(()=>location.href=accountURL('shelf'),900); return; } mk.disabled=true;
    try{ const on=await Marks.toggle(MID); setMk(on); toast(on?'책갈피 추가.':'책갈피 해제.'); }catch(e){ toast(e.code==='PERMISSION_DENIED'?'책갈피 준비 중.':'책갈피 변경 실패. '+say(e)); } finally{ mk.disabled=false; } };
  sh.onclick=()=>{ const u=location.href.split('#')[0]; if(navigator.share&&/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)){ navigator.share({title:p.t+' — 리테라',url:u}).catch(()=>{}); return; }
    (navigator.clipboard&&navigator.clipboard.writeText?navigator.clipboard.writeText(u):Promise.reject()).then(()=>toast('주소 복사됨.'),()=>toast(u)); };
  const size=d=>{ const cur=+LS.get('litera.fs')||18; let k=FS_STEPS.indexOf(cur); if(k<0) k=2; k=Math.max(0,Math.min(FS_STEPS.length-1,k+d)); LS.set('litera.fs',String(FS_STEPS[k])); document.documentElement.style.setProperty('--fs',FS_STEPS[k]+'px'); };
  sm.onclick=()=>size(-1); bg.onclick=()=>size(1);
  const mayEdit=can.edit(r)||(draft&&r), staff=mayEdit?el('p',{class:'staffline'},draft?el('span',{class:'chip',text:ST[p.st]||''}):null,p.pa>Date.now()&&!draft?el('span',{class:'chip',text:'예약 '+dots(dayOf(p.pa))}):null,
    el('a',{class:'linkbtn',href:P+'desk/write/?id='+encodeURIComponent(p.id),text:'수정'})):null;
  putIn(root,
    el('p',{class:'crumb'},el('a',{href:P+'shelf/',text:'서가'}),el('span',{text:'/'}),el('a',{href:P+'shelf/?k='+encodeURIComponent(p.k),text:p.k})),
    el('h1',{class:'dyn',text:p.t}),
    el('div',{class:'byline'},el('span',{text:p.by||'글 리테라'}),el('span',{text:dots(dayOf(p.pa))}),el('span',{text:minsOf(p.b)+'분 소요'}),el('span',{class:'sp'}),el('div',{class:'tools'},draft?null:mk,sh,sm,bg)),
    staff,body,draft?null:cm,
    el('nav',{class:'prevnext','aria-label':'앞뒤 글'},older?el('a',{href:postURL(older.id)},el('span',{text:'이전 글'}),el('strong',{class:'dyn',text:older.t})):el('span'),
      newer?el('a',{href:postURL(newer.id)},el('span',{text:'다음 글'}),el('strong',{class:'dyn',text:newer.t})):el('a',{href:P+'shelf/'},el('span',{text:'목록'}),el('strong',{text:'서가'}))));
  progress(body); if(!draft) comments('s-'+p.id,cm);
}

// ---------------------------------------------------------------- 집필실: one's own pieces; the page that writes one
function staffGate(root,s,r,need){                     // -> true when this account may not be here (and says so)
  if(need==='edit'?can.edit(r):!!r) return false;
  root.replaceChildren(el('p',{class:'done',text:need==='edit'?'편집부는 편집원·편집장 전용입니다.':'집필실은 집필원·편집원·편집장 전용입니다.'}),
    el('p',{class:'small mt'},'역할은 편집장이 지정합니다. 계정 번호 ',el('code',{text:s.uid})));
  return true;
}
const postErr=e=>e&&e.code==='PERMISSION_DENIED'?'권한이 없거나 글 규칙이 아직 게시되지 않았습니다.':say(e);
function twice(btn,label,run){                         // a button that asks once more before it does the thing
  btn.onclick=()=>{ if(btn.dataset.sure){ run(); return; } btn.dataset.sure=1; const t=btn.textContent; btn.textContent=label;
    setTimeout(()=>{ if(btn.isConnected&&!btn.disabled){ delete btn.dataset.sure; btn.textContent=t; } },3500); };
}
async function desk(){
  const root=$('#desk'); if(!root) return;
  if(!API||!API.myPosts){ root.replaceChildren(el('p',{class:'done',text:MSG.NO_SERVICE})); return; }
  let s=null; try{ s=await fresh(); }catch(e){} if(!s){ location.href=accountURL('desk'); return; }
  const r=await myRole(); if(staffGate(root,s,r)) return;
  const box=el('p',{class:'msg','aria-live':'polite'}), list=el('div');
  async function load(){
    let L; try{ L=await API.myPosts(await fresh()); }catch(e){ msg(box,postErr(e),'err'); return; }
    L.sort((a,b)=>(b.up||b.at||0)-(a.up||a.at||0));
    if(!L.length){ list.replaceChildren(el('p',{class:'done',text:'쓴 글 없음.'})); return; }
    list.replaceChildren(el('ul',{class:'plist'},...L.map(p=>{
      const open=p.st==='draft'||p.st==='sent'||p.st==='back';
      const send=p.st==='draft'||p.st==='back'?el('button',{class:'btn k sm',type:'button',text:'제출'}):null, rm=open?el('button',{class:'btn l sm',type:'button',text:'삭제'}):null;
      if(send) send.onclick=async()=>{ busy(send,true); try{ await API.savePost(await fresh(),p.id,{t:p.t,b:p.b||'',w:p.w||'',k:p.k,by:p.by||'',st:'sent'},false); msg(box,'‘'+p.t+'’ 제출.','ok'); load(); }catch(e){ busy(send,false); msg(box,postErr(e),'err'); } };
      if(rm) twice(rm,'삭제 확인',async()=>{ busy(rm,true); try{ await API.delPost(await fresh(),p.id); LS.del('litera.draft.'+s.uid+'.'+p.id); msg(box,'삭제 완료.','ok'); load(); }catch(e){ busy(rm,false); msg(box,postErr(e),'err'); } });
      return el('li',{},el('div',{},el('p',{class:'m'},el('span',{class:'chip '+p.st,text:ST[p.st]||p.st}),' ',p.k,' · ',when(p.up||p.at||Date.now()),p.st==='pub'&&p.pa>Date.now()?' · 예약 '+dots(dayOf(p.pa)):''),
          el('h3',{},el('a',{class:'hl dyn',href:open||can.edit(r)?P+'desk/write/?id='+p.id:postURL(p.id),text:p.t||'(제목 없음)'})),
          p.st==='back'&&p.note?el('p',{class:'note',text:'편집부: '+p.note}):null),
        el('div',{class:'btns'},p.st==='pub'?el('a',{class:'btn l sm',href:postURL(p.id),text:'보기'}):el('a',{class:'btn l sm',href:P+'desk/write/?id='+p.id,text:'열기'}),send,rm));
    })));
  }
  root.replaceChildren(el('div',{class:'btns staffbar'},el('a',{class:'btn k',href:P+'desk/write/',text:'새 글'}),el('span',{class:'small',text:ROLE[r]+' · '+idOf(s.email)}),
      can.edit(r)?el('a',{class:'linkbtn',href:P+'board/',text:'편집부'}):null),
    el('p',{class:'small',text:can.edit(r)?'내가 쓴 글. 편집원·편집장은 바로 발행할 수 있습니다.':'초안을 쓰고 편집부에 제출합니다. 발행은 편집부가 합니다.'}),box,list);
  load();
}
async function writePage(){
  const root=$('#write'); if(!root) return;
  if(!API||!API.savePost){ root.replaceChildren(el('p',{class:'done',text:MSG.NO_SERVICE})); return; }
  let s=null; try{ s=await fresh(); }catch(e){} if(!s){ location.href=accountURL('desk'); return; }
  const r=await myRole(); if(staffGate(root,s,r)) return;
  const ed=can.edit(r); let id=new URLSearchParams(location.search).get('id')||'', cur=null, isNew=!id, stock=false;
  if(id){
    if(!/^[a-z0-9]{2,24}$/.test(id)){ root.replaceChildren(el('p',{class:'done',text:'없는 글입니다.'})); return; }
    try{ cur=await API.post(s,id); }catch(e){}
    if(!cur&&ed){ const sp=(await shelf(true).catch(()=>[])).find(x=>x.id===id&&x.stock);          // a piece that came with the site: saved here it becomes a Firestore one
      if(sp){ cur={t:sp.t,b:sp.b,w:sp.w,k:sp.k,by:sp.by,st:'pub',pa:sp.pa,uid:s.uid}; isNew=true; stock=true; } }
    if(!cur||(cur.uid!==s.uid&&!ed)){ root.replaceChildren(el('p',{class:'done',text:'없는 글이거나 권한이 없습니다.'}),el('div',{class:'btns mt'},el('a',{class:'btn l',href:P+'desk/',text:'집필실'}))); return; }
  } else { id=API.newId(); cur={t:'',b:'',w:'',k:'수필',by:ed?'글 리테라 편집부':'글 리테라 집필실',st:'draft',uid:s.uid}; }
  const mine=cur.uid===s.uid, locked=!ed&&(cur.st==='pub'||cur.st==='gone');
  let DK='litera.draft.'+s.uid+'.'+(isNew&&!stock?'new':id), dirty=false; const note=el('p',{class:'msg','aria-live':'polite'});     // (a piece not saved yet is kept as 'new': it comes back on the next 'new piece')
  const kind=el('select',{id:'wk'},...KINDS.map(k=>el('option',{value:k,selected:k===cur.k,text:k})));
  const title=el('input',{id:'wt',type:'text',maxlength:'80',value:cur.t||'',placeholder:'제목',required:true});
  const work=el('input',{id:'ww',type:'text',maxlength:'120',value:cur.w||'',placeholder:'작품 · 작가 · 연도'});
  const by=el('input',{id:'wby',type:'text',maxlength:'30',value:cur.by||''});
  const ta=el('textarea',{id:'wb',rows:'22',maxlength:'40000',placeholder:'본문. 문단 사이는 한 줄 띄웁니다.'}); ta.value=cur.b||'';
  const count=el('span',{class:'small'}), pv=el('div',{class:'body preview',hidden:true});
  const tally=()=>{ const n=plainLen(ta.value); count.textContent=n.toLocaleString('ko-KR')+'자 · '+minsOf(ta.value)+'분'; };
  const local=()=>{ if(locked||!dirty) return; LS.set(DK,JSON.stringify({t:title.value,b:ta.value,w:work.value,k:kind.value,at:Date.now()})); };
  let lt=null; const onType=()=>{ dirty=true; tally(); clearTimeout(lt); lt=setTimeout(local,700); if(!pv.hidden) renderBody(pv,ta.value,work.value.trim()); };
  try{ const d=JSON.parse(LS.get(DK)||'null');             // what was typed here and not saved: brought back
    if(d&&!locked&&(String(d.t||'').trim()!==(cur.t||'')||String(d.b||'').trim()!==(cur.b||''))&&d.at>(cur.up||0)){ dirty=true; title.value=d.t||''; ta.value=d.b||''; work.value=d.w||''; if(KINDS.includes(d.k)) kind.value=d.k;
      msg(note,'이 기기에 남아 있던 작성 내용을 불러왔습니다.','ok'); } }catch(e){}
  const mark=(pre)=>{ const a=ta.selectionStart, v=ta.value, ls=v.lastIndexOf('\n',a-1)+1; ta.value=v.slice(0,ls)+pre+v.slice(ls); ta.focus(); ta.selectionStart=ta.selectionEnd=a+pre.length; onType(); };
  const bar=el('div',{class:'wbar'},el('button',{class:'btn l sm',type:'button',text:'소제목',on:{click:()=>mark('## ')}}),el('button',{class:'btn l sm',type:'button',text:'인용',on:{click:()=>mark('> ')}}),
    el('button',{class:'btn l sm',type:'button',text:'미리보기',on:{click:e=>{ pv.hidden=!pv.hidden; ta.hidden=!pv.hidden; e.currentTarget.textContent=pv.hidden?'미리보기':'편집'; if(!pv.hidden) renderBody(pv,ta.value,work.value.trim()); }}}),el('span',{class:'sp'}),count);
  for(const x of [title,work,ta]) x.addEventListener('input',onType); kind.addEventListener('change',()=>{ dirty=true; local(); });
  const pa=el('input',{id:'wpa',type:'datetime-local'}); if(cur.pa&&cur.pa>Date.now()) pa.value=new Date(cur.pa-new Date().getTimezoneOffset()*6e4).toISOString().slice(0,16);
  const memo=el('textarea',{id:'wn',rows:'2',maxlength:'600',placeholder:'돌려보내는 까닭(집필원에게 보입니다)'}); memo.value=cur.note||'';
  const state=el('span',{class:'chip '+cur.st,text:stock?'사이트에 든 글':ST[cur.st]||''});
  async function save(st,extra,done){
    const t=title.value.trim(); if(!t){ msg(note,'제목을 입력하십시오.','err'); title.focus(); return false; }
    if(st==='sent'||st==='pub'){ if(plainLen(ta.value)<50){ msg(note,'본문이 너무 짧습니다(50자 이상).','err'); return false; } }
    const d=Object.assign({t,b:ta.value.replace(/\r/g,'').trim(),w:work.value.trim(),k:kind.value,by:(ed?by.value.trim():cur.by)||'',st},extra||{});
    if((st==='pub'||st==='gone')&&!d.pa) d.pa=cur.pa||Date.now();
    try{ const tok=await fresh(); if(!tok) throw err('SIGNED_OUT'); await API.savePost(tok,id,d,isNew,stock?'':cur.st);
      if(isNew){ isNew=false; stock=false; try{ history.replaceState(null,'','?id='+id); }catch(e){} }
      Object.assign(cur,d,{up:Date.now()}); clearTimeout(lt); dirty=false; LS.del(DK); DK='litera.draft.'+s.uid+'.'+id; SHELFP=null; state.className='chip '+st; state.textContent=ST[st]; msg(note,done,'ok'); return true; }
    catch(e){ msg(note,'저장 실패. '+postErr(e),'err'); return false; }
  }
  const acts=el('div',{class:'btns wacts'});
  const B=(cls,text,fn)=>{ const b=el('button',{class:'btn '+cls,type:'button',text}); b.onclick=async()=>{ busy(b,true,'처리 중…'); try{ await fn(b); }finally{ busy(b,false); } }; return b; };
  function drawActs(){
    const k=[];
    if(locked){ acts.replaceChildren(el('p',{class:'small',text:'발행된 글은 편집부만 고칩니다.'})); return; }
    if(ed){
      k.push(B('l','저장',()=>save(cur.st,{ed:s.uid},'저장됨.')));
      k.push(B('k',cur.st==='pub'?'다시 발행':'발행',async()=>{ const at=pa.value?new Date(pa.value).getTime():0, when_=at>Date.now()?at:(cur.st==='pub'&&cur.pa&&cur.pa<=Date.now()?cur.pa:Date.now());
        if(await save('pub',{pa:when_,ed:s.uid,note:''},at>Date.now()?'예약 발행: '+new Date(at).toLocaleString('ko-KR')+'.':'발행됨.')) drawActs(); }));
      if(cur.st==='sent'&&!mine) k.push(B('l','반려',async()=>{ const m=memo.value.trim(); if(!m){ msg(note,'돌려보내는 까닭을 적으십시오.','err'); memo.focus(); return; } if(await save('back',{note:m,ed:s.uid},'집필원에게 돌려보냈습니다.')) drawActs(); }));
      if(cur.st==='pub'&&!isNew) k.push(B('l','내림',async()=>{ if(await save('gone',{ed:s.uid},'내렸습니다. 서가에 보이지 않습니다.')) drawActs(); }));
      if(cur.st==='gone') k.push(el('span',{class:'small',text:'내린 글. ‘발행’을 누르면 다시 올라갑니다.'}));
    } else {
      k.push(B('l','임시 저장',()=>save(cur.st==='sent'?'sent':'draft',null,'저장됨.')));
      k.push(B('k',cur.st==='sent'?'다시 제출':'편집부에 제출',async()=>{ if(await save('sent',null,'제출 완료. 편집부가 검토합니다.')) drawActs(); }));
    }
    if(!isNew&&cur.st!=='gone') k.push(el('a',{class:'linkbtn',href:postURL(id),text:cur.st==='pub'?'글 보기':'미리 보기'}));
    acts.replaceChildren(...k);
  }
  const F=(lab,ctl,hint)=>el('div',{class:'wf'},el('label',{for:ctl.id,text:lab}),ctl,hint?el('p',{class:'small',text:hint}):null);
  putIn(root,
    el('p',{class:'crumb'},el('a',{href:P+'desk/',text:'집필실'}),ed?el('span',{text:'/'}):null,ed?el('a',{href:P+'board/',text:'편집부'}):null,el('span',{class:'sp'}),state),
    !mine&&cur.who?el('p',{class:'small',text:'쓴 계정 '+idOf(cur.who)}):null,
    cur.st==='back'&&cur.note&&!ed?el('p',{class:'done',text:'편집부: '+cur.note}):null,
    el('div',{class:'wgrid'},F('분류',kind),F('제목',title)),
    F('작품 표기',work,'책을 읽고 쓴 글일 때만. 본문 맨 앞의 인용 위에 붙습니다.'),
    ed?F('글쓴이 표기',by,'이름은 싣지 않습니다.'):null,
    el('div',{class:'wf'},el('label',{for:'wb',text:'본문'}),bar,ta,pv),
    ed?el('div',{class:'wgrid'},F('발행 일시',pa,'비워 두면 바로 발행. 뒤의 시각이면 그때부터 보입니다.'),cur.st==='sent'&&!mine?F('반려 메모',memo):null):null,
    acts,note);
  if(locked) for(const x of [kind,title,work,ta]) x.disabled=true;
  tally(); drawActs();
  addEventListener('beforeunload',()=>{ clearTimeout(lt); local(); });
}

// ---------------------------------------------------------------- 편집부: what was sent in, what is out, what readers wrote
async function board(){
  const root=$('#board'); if(!root) return;
  if(!API||!API.allPosts){ root.replaceChildren(el('p',{class:'done',text:MSG.NO_SERVICE})); return; }
  let s=null; try{ s=await fresh(); }catch(e){} if(!s){ location.href=accountURL('board'); return; }
  const r=await myRole(); if(staffGate(root,s,r,'edit')) return;
  const box=el('p',{class:'msg','aria-live':'polite'}), list=el('div'), tabs=el('div',{class:'tabs',role:'tablist'}); let T='sent', L=[], stock=[];
  const TAB=[['sent','제출함'],['pub','발행'],['back','반려'],['draft','초안'],['gone','내림']];
  function draw(){
    const rows=T==='pub'?stock.filter(p=>!L.some(x=>x.id===p.id)).map(p=>Object.assign({st:'pub',stock:true},p)).concat(L.filter(p=>p.st==='pub')).sort((a,b)=>(b.pa||0)-(a.pa||0)):L.filter(p=>p.st===T);
    tabs.replaceChildren(...TAB.map(([k,t])=>{ const n=k==='pub'?L.filter(p=>p.st==='pub').length+stock.filter(p=>!L.some(x=>x.id===p.id)).length:L.filter(p=>p.st===k).length;
      return el('button',{role:'tab',type:'button','aria-selected':String(T===k),text:t+(n?' '+n:''),on:{click:()=>{ T=k; draw(); }}}); }));
    if(!rows.length){ list.replaceChildren(el('p',{class:'done',text:T==='sent'?'검토할 글 없음.':'없음.'})); return; }
    list.replaceChildren(el('ul',{class:'plist'},...rows.map(p=>{
      const rm=(can.chief(r)||p.st!=='pub')&&!p.stock?el('button',{class:'btn l sm',type:'button',text:'삭제'}):null;
      if(rm) twice(rm,'삭제 확인',async()=>{ busy(rm,true); try{ await API.delPost(await fresh(),p.id,true); SHELFP=null; msg(box,'삭제 완료.','ok'); load(); }catch(e){ busy(rm,false); msg(box,postErr(e),'err'); } });
      return el('li',{},el('div',{},el('p',{class:'m'},p.k,' · ',p.stock?'사이트에 든 글':idOf(p.who||''),' · ',p.st==='pub'?(p.pa>Date.now()?'예약 ':'')+dots(dayOf(p.pa||0)):when(p.up||p.at||Date.now())),
          el('h3',{},el('a',{class:'hl dyn',href:P+'desk/write/?id='+p.id,text:p.t||'(제목 없음)'})),p.st==='back'&&p.note?el('p',{class:'note',text:'메모: '+p.note}):null),
        el('div',{class:'btns'},el('a',{class:'btn k sm',href:P+'desk/write/?id='+p.id,text:p.st==='sent'?'검토':'수정'}),p.st==='pub'?el('a',{class:'btn l sm',href:postURL(p.id),text:'보기'}):null,rm));
    })));
  }
  async function load(){
    try{ L=await API.allPosts(await fresh()); }catch(e){ msg(box,postErr(e),'err'); L=[]; }
    try{ stock=(await shelf(true)).filter(p=>p.stock); }catch(e){ stock=[]; }
    draw();
  }
  const cm=el('div',{id:'mod'});
  root.replaceChildren(el('div',{class:'btns staffbar'},el('a',{class:'btn k',href:P+'desk/write/',text:'새 글'}),el('span',{class:'small',text:ROLE[r]+' · '+idOf(s.email)}),
      el('a',{class:'linkbtn',href:P+'desk/',text:'집필실'}),can.chief(r)?el('a',{class:'linkbtn',href:P+'admin/',text:'편집장실'}):null),
    el('section',{class:'adm'},el('h2',{text:'글'}),tabs,box,list),cm);
  load(); modComments(cm);
}
function modComments(root){                            // comments: the latest hundred, reported ones first
  const mod=el('ul',{class:'modlist'}), mbox=el('p',{class:'msg','aria-live':'polite'});
  root.append(el('section',{class:'adm'},el('h2',{text:'댓글'}),el('p',{class:'small',text:'최근 100건. 신고된 댓글 우선. 삭제는 복구할 수 없습니다.'}),mod,mbox));
  async function loadComments(){
    if(!API.recentComments) return;
    let cs, fl; try{ const t=await fresh(); [cs,fl]=await Promise.all([API.recentComments(t),API.flags(t)]); }
    catch(x){ msg(mbox,x.code==='PERMISSION_DENIED'?'댓글 규칙 미게시(Firestore 규칙 게시 필요).':'댓글 수신 실패. '+say(x),'err'); return; }
    const flagged=new Set(fl.map(f=>f.id)); let titles={}; try{ for(const p of await getIdx()) titles[p.id]=p.t; }catch(e){}
    try{ for(const p of await shelf(true)) titles['s-'+p.id]=p.t; }catch(e){}
    cs.sort((a,b)=>(flagged.has(b.id)-flagged.has(a.id))||((b.at||0)-(a.at||0)));
    mod.replaceChildren(...cs.map(c=>{
      const rm=el('button',{class:'btn l sm',type:'button',text:'삭제'}), keep=flagged.has(c.id)?el('button',{class:'btn l sm',type:'button',text:'신고 종결'}):null;
      rm.onclick=async()=>{ busy(rm,true); try{ const t=await fresh(); await API.delComment(t,c.id); if(flagged.has(c.id)) await API.delFlag(t,c.id).catch(()=>{}); await loadComments(); msg(mbox,'삭제 완료.','ok'); }catch(x){ busy(rm,false); msg(mbox,say(x),'err'); } };
      if(keep) keep.onclick=async()=>{ busy(keep,true); try{ await API.delFlag(await fresh(),c.id); await loadComments(); }catch(x){ busy(keep,false); msg(mbox,say(x),'err'); } };
      return el('li',{},el('div',{},el('div',{class:'m'},el('b',{text:idOf(c.who)}),' · ',c.at?when(c.at):'',' · ',el('a',{href:String(c.a).startsWith('s-')?postURL(c.a.slice(2)):P+'a/'+c.a+'/',class:'linkbtn',text:titles[c.a]||c.a}),flagged.has(c.id)?el('span',{class:'fl',text:'신고됨'}):null),el('p',{text:c.t||''})),
                el('div',{class:'btns'},keep,rm));
    }));
  }
  loadComments();
}

// ---------------------------------------------------------------- a line of notice (the chief editor writes it), the reading line, the quick search
async function notice(){
  if(!API||!API.notice||$('.notice')) return;
  let n=null; try{ const c=JSON.parse(sessionStorage.getItem('litera.notice')||'null'); if(c&&Date.now()-c.at<3e5) n=c.n; else { n=await API.notice(); sessionStorage.setItem('litera.notice',JSON.stringify({n,at:Date.now()})); } }catch(e){ return; }
  if(!n||!n.t) return; let shut=''; try{ shut=sessionStorage.getItem('litera.notice.x')||''; }catch(e){} if(shut===n.t) return;
  const u=/^https:\/\//.test(n.u||'')||String(n.u||'').startsWith(P)?n.u:'';
  const x=el('button',{class:'ic',type:'button','aria-label':'공지 닫기',text:'×',on:{click:()=>{ try{ sessionStorage.setItem('litera.notice.x',n.t); }catch(e){} box.remove(); }}});
  const box=el('div',{class:'notice',role:'status'},el('div',{class:'wrap'},u?el('a',{href:u,text:n.t}):el('span',{text:n.t}),x));
  const st=$('.stage'), m=$('#main'); if(st) st.after(box); else if(m) m.prepend(box);
}
function progress(body){                               // how far down the piece the window is: a thin line under the bar
  body=body||$('.story .body')||$('.body'); if(!body||$('.prog')) return;
  const bar_=el('i'), box=el('div',{class:'prog','aria-hidden':'true'},bar_); document.body.append(box);
  const f=()=>{ const r=body.getBoundingClientRect(), h=r.height-innerHeight*0.6; bar_.style.transform='scaleX('+(h>0?Math.max(0,Math.min(1,(80-r.top)/h)):0)+')'; };
  f(); addEventListener('scroll',f,{passive:true}); addEventListener('resize',f);
}
let QS=null;
async function quickSearch(){                          // titles and first lines, from any page ('/' or the glass in the bar)
  if(QS){ QS.hidden=false; QS.querySelector('input').focus(); return; }
  const inp=el('input',{type:'search',placeholder:'제목·낱말 검색','aria-label':'검색',spellcheck:'false'}), out=el('ul',{class:'list'}), n=el('p',{class:'small'});
  QS=el('div',{class:'qs',role:'dialog','aria-label':'검색'},el('div',{class:'qsbox'},el('form',{class:'quick'},inp,el('button',{class:'btn l',type:'button',text:'닫기',on:{click:()=>shut()}})),n,out));
  const shut=()=>{ QS.hidden=true; };
  document.body.append(QS); inp.focus();
  QS.addEventListener('click',e=>{ if(e.target===QS) shut(); }); QS.addEventListener('keydown',e=>{ if(e.key==='Escape') shut(); });
  QS.querySelector('form').addEventListener('submit',e=>{ e.preventDefault(); const a=out.querySelector('a'); if(a) location.href=a.href; else location.href=P+'search/?q='+encodeURIComponent(inp.value.trim()); });
  let all=[], sh=[]; try{ all=await getIdx(); }catch(e){} try{ sh=await shelf(); }catch(e){}
  const hay=all.map(p=>(p.t+' '+(p.d||'')+' '+p.x+' '+p.an).toLowerCase()), hay2=sh.map(p=>(p.t+' '+p.w+' '+leadOf(p.b,200)).toLowerCase());
  const run=()=>{ const terms=inp.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if(!terms.length){ out.replaceChildren(); n.textContent='창간호 '+all.length+'편, 서가 '+sh.length+'편.'; return; }
    const a=all.filter((p,i)=>terms.every(t=>hay[i].includes(t))), b=sh.filter((p,i)=>terms.every(t=>hay2[i].includes(t)));
    n.textContent=a.length+b.length?(a.length+b.length)+'편':'결과 없음.';
    putIn(out,...b.slice(0,4).map(srow),...a.slice(0,8).map(p=>row(p)),a.length>8?el('li',{},el('a',{class:'lnk',href:P+'search/?q='+encodeURIComponent(inp.value.trim()),text:'전체 결과 '+a.length+'편'})):null); };
  inp.addEventListener('input',run); run();
}

bar(); home(); contents(); piece(); issue(); account(); admin(); saved(); search(); letter(); subAct(); themeSwitch(); keys(); Seen.mark(); retireOldWorker();
shelfPage(); postPage(); desk(); writePage(); board(); notice(); if($('.story')) progress();
})();
