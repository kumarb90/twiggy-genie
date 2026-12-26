const $=id=>document.getElementById(id);
let me=null, busy=false, stream=null, noticeTimer;
const el=(tag,cls,text)=>{
  const n=document.createElement(tag);
  if(cls) n.className=cls;
  if(text!==undefined) n.textContent=text;
  return n;
};
function notify(message) {
  $('notice').textContent=message; $('notice').hidden=false;
  clearTimeout(noticeTimer); noticeTimer=setTimeout(()=>$('notice').hidden=true,4000);
}
async function api(path,method='GET',body) {
  const r=await fetch(path,{method,headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});
  const data=await r.json();
  if(!r.ok) throw Error(data.error || 'Request failed');
  return data;
}
const tool=(name,args={})=>api('/api/commerce/'+name,'POST',args);
function page(name) {
  for(const n of document.querySelectorAll('.page')) n.hidden=n.id!==name+'-page';
  for(const n of document.querySelectorAll('.nav')) n.classList.toggle('active',n.dataset.page===name);
  if(name==='explore') void search();
  if(name==='orders') void loadOrders();
  if(name==='profile') fillProfile();
}
document.querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>page(b.dataset.page));
document.querySelector('.brand').onclick=e=>{e.preventDefault();page('genie');};
for(const id of ['account','edit-location','edit-profile']) $(id).onclick=()=>page('profile');
function renderProfile() {
  const p=me.profile;
  $('city-label').textContent=p.city;
  $('account-name').textContent=me.name;
  document.querySelector('.avatar').textContent=me.name[0].toUpperCase();
  const tags=el('div','tags');
  for(const t of [p.diet==='nonveg'?'Non vegetarian':p.diet==='veg'?'Vegetarian':p.diet==='jain'?'Jain':'Eggetarian','₹'+p.budget+' budget',...p.allergens.map(a=>'No '+a.replaceAll('_',' '))])
    tags.append(el('span','tag',t));
  $('preferences').replaceChildren(tags);
}
function fillProfile() {
  if(!me) return;
  const p=me.profile;
  $('profile-city').value=p.city; $('profile-address').value=p.address;
  $('profile-diet').value=p.diet; $('profile-allergens').value=p.allergens.join(', ');
  $('profile-budget').value=p.budget; $('profile-lat').value=p.lat; $('profile-lng').value=p.lng;
  $('logout').hidden=me.name==='Guest';
}
function renderCart(c) {
  const root=$('cart-content'); root.replaceChildren();
  if(!c.items.length) {
    const empty=el('div','empty'); empty.append(el('span','empty-icon','▱'),el('div','','Your basket is empty'),el('small','muted','Ask Genie to find a meal.'));
    root.append(empty); return;
  }
  root.append(el('p','muted',c.restaurant.name));
  for(const d of c.items) {
    const row=el('div','cart-row'), info=el('div','',d.name);
    info.append(el('small','',d.quantity+' × ₹'+d.price));
    const remove=el('button','text-btn','Remove');
    remove.onclick=async()=>{try {renderCart(await api('/api/cart/'+d.id,'PATCH',{quantity:0}));} catch(e){notify(e.message);}};
    row.append(info,remove); root.append(row);
  }
  const total=el('div','total-row'); total.append(el('span','','Total'),el('span','','₹'+c.total));
  const review=el('button','primary wide','Review order');
  review.onclick=()=>{page('genie');void send('Preview my order');};
  const clear=el('button','text-btn','Clear basket');
  clear.onclick=async()=>{try{renderCart(await api('/api/cart','DELETE'));}catch(e){notify(e.message);}};
  root.append(total,review,clear);
}
function messageNode(role,text='') {
  const row=el('div','message '+role), bubble=el('div','bubble'), p=el('p','',text);
  if(role==='assistant') row.append(el('span','bot','✦'));
  bubble.append(p); row.append(bubble); $('messages').append(row);
  $('messages').scrollTop=$('messages').scrollHeight;
  return {row,bubble,p};
}
function traceNode(bubble,events) {
  if(!events.length) return;
  const details=el('details','trace'), summary=el('summary','','Tool trace · '+events.length+' calls');
  details.append(summary);
  for(const e of events) {
    const line=el('pre','',e.name+' ('+e.latency_ms+' ms)\n'+JSON.stringify(e.args,null,2)+(e.error?'\nError: '+e.error:''));
    details.append(line);
  }
  bubble.append(details);
}
async function send(text) {
  if(busy || !text.trim()) return;
  busy=true; $('chat-input').value=''; $('chat-form').querySelector('button').disabled=true;
  messageNode('user',text);
  const reply=messageNode('assistant'), events=[];
  reply.p.textContent='Thinking…';
  try {
    const response=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:text})});
    if(!response.ok) throw Error((await response.json()).error || 'Chat failed');
    const reader=response.body.getReader(), decoder=new TextDecoder();
    let buffer='', started=false;
    while(true) {
      const {value,done}=await reader.read(); if(done) break;
      buffer+=decoder.decode(value,{stream:true});
      const blocks=buffer.split('\n\n'); buffer=blocks.pop();
      for(const block of blocks) {
        if(!block.startsWith('data: ')) continue;
        const ev=JSON.parse(block.slice(6));
        if(ev.type==='tool') { events.push(ev); reply.p.textContent='Checking '+ev.name.replaceAll('_',' ')+'…'; }
        if(ev.type==='delta') {
          if(!started){reply.p.textContent='';started=true;}
          reply.p.textContent+=ev.text;
          $('messages').scrollTop=$('messages').scrollHeight;
        }
        if(ev.type==='done') {
          reply.p.textContent=ev.reply; traceNode(reply.bubble,events); renderCart(ev.cart);
          if(ev.order) watchOrder(ev.order.id);
        }
        if(ev.type==='error') throw Error(ev.error);
      }
    }
  } catch(e) {reply.p.textContent=e.message;notify(e.message);}
  finally {busy=false;$('chat-form').querySelector('button').disabled=false;}
}
$('chat-form').onsubmit=e=>{e.preventDefault();void send($('chat-input').value);};
document.querySelectorAll('#suggestions button').forEach(b=>b.onclick=()=>void send(b.textContent));
function watchOrder(id) {
  if(stream) stream.close();
  $('live-order').hidden=false;
  stream=new EventSource('/api/orders/'+encodeURIComponent(id)+'/events');
  stream.onmessage=e=>{
    const o=JSON.parse(e.data);
    $('order-status').replaceChildren(el('span','status',o.status.replaceAll('_',' ')),el('p','muted',o.restaurant_name+' · ₹'+o.total));
    if(['DELIVERED','CANCELLED'].includes(o.status)) stream.close();
  };
}
async function search() {
  try {
    const args={limit:40};
    if($('search-cuisine').value.trim()) args.cuisine=$('search-cuisine').value.trim();
    if($('search-price').value) args.max_price=Number($('search-price').value);
    const {restaurants}=await tool('search_restaurants',args);
    const root=$('catalogue');root.replaceChildren();$('menu').replaceChildren();
    if(!restaurants.length) root.append(el('p','muted','No matching restaurants.'));
    for(const r of restaurants) {
      const card=el('article','food-card');
      card.append(el('div','kicker',r.cuisine),el('h3','',r.name),el('p','muted','★ '+r.rating+' · From ₹'+r.min_price+' · '+r.eta_minutes+' min'));
      const b=el('button','secondary','View menu');b.onclick=()=>void showMenu(r.id);card.append(b);root.append(card);
    }
  } catch(e){notify(e.message);}
}
async function showMenu(id) {
  try {
    const m=await tool('get_menu',{restaurant_id:id}), root=$('menu');
    root.replaceChildren(el('h3','',m.restaurant.name+' · Menu'));
    const grid=el('div','catalogue');
    for(const d of m.dishes) {
      const card=el('article','food-card');
      card.append(el('h3','',d.name),el('p','muted','₹'+d.price+' · '+d.eta_minutes+' min · Spice '+d.spice_level+'/5'),
        el('p','muted','Allergens: '+(d.allergens.join(', ') || 'None listed')));
      const b=el('button','secondary',d.available?'Add to basket':'Unavailable');b.disabled=!d.available;
      b.onclick=async()=>{try{renderCart(await tool('add_to_cart',{dish_id:d.id}));notify('Added to basket');}catch(e){notify(e.message);}};
      card.append(b);grid.append(card);
    }
    root.append(grid);root.scrollIntoView({behavior:'smooth'});
  } catch(e){notify(e.message);}
}
$('search-form').onsubmit=e=>{e.preventDefault();void search();};
async function loadOrders() {
  try {
    const {orders}=await api('/api/orders'), root=$('orders-list');root.replaceChildren();
    if(!orders.length) root.append(el('p','empty','No orders yet.'));
    for(const o of orders) {
      const row=el('div','order-row'), info=el('div','',o.restaurant_name);
      info.append(el('small','muted',new Date(o.created_at).toLocaleString()+' · ₹'+o.total));
      const actions=el('div','auth-actions'), status=el('span','status',o.status.replaceAll('_',' '));
      const track=el('button','secondary','Track');track.onclick=()=>{page('genie');watchOrder(o.id);};
      actions.append(status,track);
      if(!['OUT_FOR_DELIVERY','DELIVERED','CANCELLED'].includes(o.status)) {
        const cancel=el('button','secondary','Cancel');cancel.onclick=async()=>{try{await tool('cancel_order',{order_id:o.id});notify('Order cancelled');void loadOrders();}catch(e){notify(e.message);}};
        actions.append(cancel);
      }
      row.append(info,actions);root.append(row);
    }
  } catch(e){notify(e.message);}
}
$('profile-form').onsubmit=async e=>{
  e.preventDefault();
  const city=$('profile-city').value;
  const p={city,address:$('profile-address').value,diet:$('profile-diet').value,
    allergens:$('profile-allergens').value.split(',').map(s=>s.trim()).filter(Boolean),budget:Number($('profile-budget').value)};
  if(city===me.profile.city && $('profile-lat').value && $('profile-lng').value) {
    p.lat=Number($('profile-lat').value);p.lng=Number($('profile-lng').value);
  } else if(city!==me.profile.city) {
    // The server resets coordinates to the selected city centre.
  }
  try{me=await api('/api/profile','PATCH',p);renderProfile();notify('Preferences saved');page('genie');}catch(err){notify(err.message);}
};
$('profile-city').onchange=()=>{$('profile-lat').value='';$('profile-lng').value='';};
$('auth-form').onsubmit=async e=>{
  e.preventDefault();
  try {
    const result=await api('/api/auth/'+(e.submitter?.value || 'login'),'POST',{email:$('email').value,password:$('password').value,profile:me.profile});
    me=result.user;location.reload();
  } catch(err){notify(err.message);}
};
$('logout').onclick=async()=>{try{await api('/api/auth/logout','POST',{});location.reload();}catch(e){notify(e.message);}};
async function init() {
  try {
    try {me=await api('/api/me');} catch {me=(await api('/api/guest','POST',{})).user;}
    renderProfile();renderCart(await api('/api/cart'));
    const {messages}=await api('/api/chat/history');
    for(const m of messages) messageNode(m.role,m.text);
    const {orders}=await api('/api/orders');
    if(orders[0] && !['DELIVERED','CANCELLED'].includes(orders[0].status)) watchOrder(orders[0].id);
  } catch(e){notify(e.message);}
}
void init();
