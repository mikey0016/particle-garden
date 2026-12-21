'use strict';
const endpoint=location.hostname==='127.0.0.1'?'http://127.0.0.1:9174/garden.php':'https://zarralar.vilipay.uz/garden.php';
let user=null,stats={},counts={},signup=false,seq=0;
const sessionKey='garden.session.v1';
const current=()=>modes[k]+'/'+num;
async function api(op,args={}){
 const token=sessionStorage.getItem(sessionKey)||'';
 let response;
 try{response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op,token,...args}),signal:AbortSignal.timeout(12000)})}catch{throw Error('Server bilan aloqa yo‘q. Qayta urinib ko‘ring.')}
 const result=await response.json().catch(()=>({error:'Server javob bermadi.'}));
 if(response.status===401){sessionStorage.removeItem(sessionKey);user=null;paint();showAuth()}
 if(result.error)throw Error(result.error);
 return result
}
function paint(){
 el('account').textContent=user?'@'+user.name:'Kirish';
 for(let btn of document.querySelectorAll('.heart')){
 let row=stats[btn.dataset.scene||current()];
 btn.textContent=(+row?.mine?'♥ ':'♡ ')+(row?.likes||0);
 btn.setAttribute('aria-pressed',String(!!+row?.mine))
 }
 el('commentLink').textContent='Izohlar '+(counts[current()]||0);
}
async function refresh(){
 const id=++seq,r=await api('stats');if(seq!==id)return;
 user=r.me||null;stats=Object.fromEntries(r.stats.map(s=>[s.scene,s]));counts=Object.fromEntries(r.counts.map(s=>[s.scene,s.n]));paint();
}
function showAuth(create=false){
 signup=create;el('alertAuth').textContent='';el('authForm').hidden=!!user;el('profile').hidden=!user;
 el('authTitle').textContent=user?'@'+user.name:create?'Ro‘yxatdan o‘tish':'Kirish';
 el('submitAuth').textContent=create?'Hisob yaratish':'Kirish';
 el('changeAuth').textContent=create?'Hisobim bor · Kirish':'Ro‘yxatdan o‘tish';
 el('repeat').hidden=!create;el('again').required=create;
 el('password').autocomplete=create?'new-password':'current-password';
 el('activity').textContent=Object.values(stats).filter(a=>+a.mine).length+' ta sahnani yoqtirdingiz.';
 if(!el('auth').open)el('auth').showModal()
}
el('account').onclick=()=>showAuth();el('changeAuth').onclick=()=>showAuth(!signup);
el('authForm').onsubmit=async e=>{
 e.preventDefault();let pass=el('password').value;
 if(signup&&pass!==el('again').value){el('alertAuth').textContent='Parollar mos emas.';return}
 el('submitAuth').disabled=true;
 try{
 const r=await api(signup?'register':'login',{name:el('username').value.trim(),pass});
 sessionStorage.setItem(sessionKey,r.token);user={name:r.name};e.target.reset();el('auth').close();paint();await refresh();poll()
 }catch(e){el('alertAuth').textContent=e.message}finally{el('submitAuth').disabled=false}
};
el('logout').onclick=async()=>{try{await api('logout');sessionStorage.removeItem(sessionKey);user=null;el('auth').close();await refresh();poll()}catch(e){el('alertAuth').textContent=e.message}};
document.addEventListener('click',async e=>{
 let btn=e.target.closest('.heart');if(!btn)return;
 if(!user)return showAuth();
 const scene=btn.dataset.scene||current(),on=!+stats[scene]?.mine;
 btn.disabled=true;
 try{let r=await api('like',{scene,on});stats[scene]={likes:r.likes,mine:on};paint()}catch(e){alert(e.message)}finally{btn.disabled=false}
});
function thread(panel,chat){
 panel.insertAdjacentHTML('beforeend','<p class="hint">Yozganlaringiz hammaga ko‘rinadi.</p><button class="more" hidden>Avvalgilarini ko‘rish</button><div class="log" aria-live="polite"></div><form class="row"><input class="post" maxlength="800" required placeholder="'+(chat?'Xabar yozing…':'Izoh qoldiring…')+'"><button class="send">Yuborish</button></form><div role="status" class="feedback"></div>');
 let log=panel.querySelector('.log'),form=panel.querySelector('form'),field=form.querySelector('input'),notice=panel.querySelector('.feedback'),more=panel.querySelector('.more'),version=0,rows=[],key='',older=false;
 const active=()=>chat?el('chat').open:v.open;
 function draw(stick){
 let nearBottom=log.scrollHeight-log.scrollTop-log.clientHeight<50;
 log.replaceChildren();
 if(!rows.length)log.textContent=chat?'Hali xabarlar yo‘q.':'Birinchi izohni yozing.';
 for(let r of rows){
 let d=document.createElement('div'),b=document.createElement('b'),when=document.createElement('time'),p=document.createElement('p');
 d.className='msg';b.textContent='@'+r.name;p.textContent=r.body;when.textContent=new Date(r.created*1000).toLocaleString('uz-UZ',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
 if(+r.mine){let del=document.createElement('button');del.textContent='O‘chirish';del.onclick=async()=>{if(confirm('O‘chirilsinmi?'))try{await api('delete',{scene:key,id:r.id});rows=rows.filter(a=>a.id!==r.id);draw(false);await load();await refresh()}catch(e){notice.textContent=e.message}};d.append(del)}
 d.append(b,when,p);log.append(d)
 }
 if(stick||nearBottom)log.scrollTop=log.scrollHeight;
 }
 async function load(stick=false,back=false){
 if(!active())return;
 let scene=chat?'global':current(),id=++version;
 if(scene!==key){rows=[];key=scene;field.value='';log.textContent='Yuklanmoqda…';more.hidden=true;older=false;stick=true}
 try{
 let data=await api('read',{scene,...(back?{before:rows[0]?.id}:{})});if(id!==version)return;
 let prev=JSON.stringify(rows),height=log.scrollHeight;
 if(back){rows=data.concat(rows);older=true}
 else rows=older&&data.length===60?rows.filter(x=>x.id<data[0].id).concat(data):data;
 if(back||!older)more.hidden=data.length<60;
 if(prev!==JSON.stringify(rows)||stick||log.textContent==='Yuklanmoqda…')draw(stick);
 if(back)log.scrollTop=log.scrollHeight-height;
 if(notice.dataset.error==='read')notice.textContent=''
 }catch(e){notice.dataset.error='read';notice.textContent=e.message}
 }
 more.onclick=()=>load(false,true);
 form.onsubmit=async e=>{e.preventDefault();if(!user)return showAuth();if(!field.value.trim())return;
 let button=form.querySelector('button');button.disabled=true;notice.textContent='';
 try{await api('post',{scene:key,body:field.value.trim()});field.value='';await load(true);await refresh()}catch(e){notice.dataset.error='post';notice.textContent=e.message}finally{button.disabled=false}};
 return load
}
const comments=thread(el('comments'),false),chatFeed=thread(el('chat'),true);
function poll(){if(document.hidden)return;if(el('chat').open)chatFeed();else if(v.open)comments()}
window.updateThread=()=>{paint();if(v.open){v.scrollTop=0;comments(true)}};
el('commentLink').onclick=()=>el('comments').scrollIntoView({behavior:'smooth'});
el('chatOpen').onclick=()=>{el('chat').showModal();chatFeed(true)};
window.updateThread();refresh().catch(e=>{el('account').title=e.message});
setInterval(poll,3000);setInterval(()=>{if(!document.hidden)refresh().catch(()=>{})},15000);
