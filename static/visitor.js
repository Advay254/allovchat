const $=id=>document.getElementById(id);
const el=(t,c,x)=>{const e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e};
const slug=location.pathname.split('/')[2];
const td=new TextDecoder();
let token='',tsKey='',pub={},info={},busy=false;
const ttlWord=h=>h>=168?'7 days':h>=72?'3 days':h>=24?'24 hours':h+(h===1?' hour':' hours');
const gone=()=>{e2e.K.del('g:'+slug);location.reload()};
// A return link carries the chat's key in the part after #, which browsers never send to a server.
function importFragment(){
  const m=location.hash.match(/^#k=([A-Za-z0-9_-]+)$/);if(!m)return;
  try{const ent=JSON.parse(td.decode(e2e.unb64(m[1])));if(ent&&ent.priv&&ent.pub&&ent.lpub)e2e.K.set('g:'+slug,ent)}catch(e){}
  history.replaceState(null,'',location.pathname);
}
function openChat(){vt(()=>{$('start').hidden=true;$('chatview').hidden=false;document.body.classList.add('chat-open');mountChat($('chatview'),'/api/l/'+slug,'v',gone);offers()})}
function loadTS(key){
  // Only Turnstile's public site key is used here. The secret key stays on the server and is checked there.
  const s=document.createElement('script');s.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';s.async=true;
  s.onload=()=>turnstile.render('#ts',{sitekey:key,callback:t=>{token=t}});document.head.append(s);
}
function fail(msg){$('serr').textContent=msg;$('serr').hidden=false;shake($('sf'))}
$('sf').onsubmit=async e=>{e.preventDefault();if(busy)return;$('serr').hidden=true;
  const msg=$('sm').value.trim();if(!msg)return;
  if(tsKey&&!token){fail('Complete the human check first');return}
  busy=true;const b=$('sbtn');b.setAttribute('aria-busy','true');
  try{
    // The guest's token is made here, so repeating this request (lost response, double tap, reload) finds the same chat.
    let ent=e2e.K.get('g:'+slug),tok;
    const body={message:msg,turnstile:token};
    if(info.pub){
      if(!e2e.ok){fail('This browser cannot do end-to-end encryption. Try a newer one.');return}
      if(!ent||ent.lpub!==info.pub){const p=await e2e.newPair();ent={priv:p.priv,pub:p.pub,lpub:info.pub}}
      if(!ent.tok)ent.tok=e2e.rand(16);
      e2e.K.set('g:'+slug,ent);tok=ent.tok;
      body.message=await e2e.seal(await e2e.shared(ent.priv,info.pub),msg,'v');body.pub=ent.pub;
    }else{tok=sessionStorage.getItem('tok_'+slug)||e2e.rand(16);sessionStorage.setItem('tok_'+slug,tok)}
    body.token=tok;
    await api('/api/l/'+slug+'/start',body);haptic('success');openChat()
  }catch(er){fail(er.message||'Something went wrong. Please try again.');if(tsKey&&window.turnstile){turnstile.reset();token=''}}
  finally{b.removeAttribute('aria-busy');busy=false}};

// Optional: keep this chat in an account so closing the tab never loses it.
// The chat's key goes into the account's key vault in the same request, so a saved chat can be read on any device.
async function claim(){
  if(!(await vaultui.ensure())){toast("Couldn't back up this chat's key, so it was not saved. Try again.");return false}
  const st=await api('/api/l/'+slug+'/state'),ent=e2e.K.get('g:'+slug);
  const cid=(await api('/api/l/'+slug+'/chat-id')).id;
  let body={};
  if(st.e2e){
    if(!ent||!ent.priv){toast("This browser doesn't have this chat's key, so it can't be saved.");return false}
    body.key=await vault.sealKey('chat',cid,ent);
  }
  await api('/api/l/'+slug+'/claim',body);
  if(body.key)e2e.K.set('synced',[...new Set([...(e2e.K.get('synced')||[]),'g:'+slug])]);
  haptic('success');toast('Saved. Find it under Chats in your account.');
  const c=document.querySelector('.guest-banner');if(c)c.remove();
  return true}
function authSheet(){
  let mode=pub.registration_open?'register':'login';
  sheet('Save this chat',(box,close)=>{
    const f=el('form');f.style.cssText='display:flex;flex-direction:column;gap:12px';
    const t=el('p','fine'),u=el('input'),p=el('input'),err=el('p','err'),ok=el('button','btn wide'),sw=el('button','linkbtn');
    u.autocomplete='username';u.autocapitalize='none';u.required=true;u.placeholder='Username';p.type='password';p.required=true;p.placeholder='Password';err.hidden=true;err.setAttribute('role','alert');ok.type='submit';sw.type='button';
    const set=()=>{t.textContent=mode==='register'?'Create an account to pick this chat up again on any device. Your name in the chat stays a temporary alias.':'Log in to save this chat to your account.';ok.textContent=mode==='register'?'Create account and save':'Log in and save';sw.textContent=mode==='register'?'I already have an account':'Create an account instead';sw.hidden=!pub.registration_open;p.autocomplete=mode==='register'?'new-password':'current-password'};
    sw.onclick=()=>{mode=mode==='register'?'login':'register';set()};set();
    f.onsubmit=async e=>{e.preventDefault();err.hidden=true;ok.setAttribute('aria-busy','true');
      try{await api('/api/'+mode,{username:u.value,password:p.value});close();await vaultui.afterAuth(p.value);await claim()}
      catch(er){ok.removeAttribute('aria-busy');err.textContent=er.message;err.hidden=false;shake(f)}};
    f.append(u,p,err,ok);box.append(t,f,sw);
  });
}
// Honest and always there for a guest whose chat isn't saved: without an account, this chat exists only on this device.
// "Hide" lasts for this browser session only. It comes back the next time the page is opened.
async function banner(){
  let st;try{st=await api('/api/l/'+slug+'/state')}catch(e){return}
  if(st.saved||sessionStorage.getItem('hidebanner_'+slug))return;
  let signedIn=false;try{await api('/api/me');signedIn=true}catch(e){}
  const card=el('div','guest-banner'),row=el('div','row'),yes=el('button','btn sm',signedIn?'Save to my account':'Create an account'),no=el('button','btn soft sm','Hide for now');
  card.setAttribute('role','note');
  card.append(el('p',null,'This chat only exists on this device. Create an account to keep it everywhere.'));
  yes.onclick=async()=>{if(signedIn){try{await claim()}catch(e){toast(e.message)}}else authSheet()};
  no.onclick=()=>{sessionStorage.setItem('hidebanner_'+slug,'1');card.remove()};
  row.append(yes,no);card.append(row);
  const head=$('chatview').querySelector('.chat-head');if(head)head.after(card);
}
// One offer at a time: alerts first (they matter most while the request is pending), then saving the chat.
async function offerPush(){
  const scope={kind:'thread',slug};
  if(localStorage.getItem('nopush_'+slug)||!(await push.canAsk(scope))){push.sync(scope);return}
  await new Promise(done=>{
    const card=el('div','save-card'),row=el('div','row'),yes=el('button','btn sm','Turn on notifications'),no=el('button','btn soft sm','Not now');
    const fin=()=>{card.remove();done()};
    card.append(el('b',null,'Want a nudge when they reply?'),el('p','fine','Get a short alert when they accept or write back, even if you close this tab. It never shows names or message text.'));
    yes.onclick=async()=>{try{await push.enable(scope);toast('Notifications are on');fin()}catch(e){toast(e.message)}};
    no.onclick=()=>{localStorage.setItem('nopush_'+slug,'1');fin()};
    row.append(yes,no);card.append(row);
    const head=$('chatview').querySelector('.chat-head');if(head)head.after(card);else done();
  });
}
async function offers(){banner();await offerPush()}
async function boot(){
  importFragment();
  try{pub=await api('/api/public');document.title=pub.name+': private chat'}catch(e){}
  try{info=await api('/api/l/'+slug+'/info')}catch(e){$('gone').hidden=false;return}
  $('lbl').textContent=info.label;
  if(info.about){$('about').textContent=info.about;$('about').hidden=false}
  $('welcome').textContent=info.welcome||'Send a message. They will not see who you are, and you do not need an account.';
  $('nico').innerHTML=ico(info.pub?'lock':'clock',20);
  $('ttlnote').textContent=(info.pub?'Your messages are end-to-end encrypted. ':'')+'This chat is deleted automatically after '+ttlWord(info.ttl_hours)+'. You can leave any time with one tap.';
  try{await api('/api/l/'+slug+'/state');$('chatview').hidden=false;document.body.classList.add('chat-open');mountChat($('chatview'),'/api/l/'+slug,'v',gone);offers()}
  catch(e){$('start').hidden=false;stagger(document.querySelector('.intro-in'));if(pub.turnstile_site){tsKey=pub.turnstile_site;loadTS(tsKey)}}
}
boot();
