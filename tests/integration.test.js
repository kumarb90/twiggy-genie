import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

process.env.DB_PATH=':memory:';
const {createApp}=await import('../src/server.js');
const store=await import('../src/store.js');
let server,base;
before(async()=>{
  server=await new Promise(resolve=>{const s=createApp().listen(0,'127.0.0.1',()=>resolve(s));});
  base='http://127.0.0.1:'+server.address().port;
});
after(async()=>{if(server) await new Promise(resolve=>server.close(resolve));});
async function request(path,{method='GET',token,body}={}) {
  const r=await fetch(base+path,{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{})},
    body:body?JSON.stringify(body):undefined});
  return {status:r.status,data:await r.json()};
}
const post=(path,body,token)=>request(path,{method:'POST',body,token});
async function fresh(profile={diet:'veg',allergens:[],city:'Bengaluru',budget:500}) {
  const r=await post('/api/eval/token',profile);assert.equal(r.status,200);return r.data.token;
}
async function turn(token,message) {
  const r=await fetch(base+'/api/chat',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({message})});
  const events=(await r.text()).split('\n\n').filter(x=>x.startsWith('data: ')).map(x=>JSON.parse(x.slice(6)));
  assert.ok(!events.some(x=>x.type==='error'),JSON.stringify(events));
  return events.find(x=>x.type==='done');
}
test('auth, profile and private carts',async()=>{
  assert.equal((await request('/api/cart')).status,401);
  const signup=await post('/api/auth/signup',{email:'test@example.com',password:'safe-password',profile:{diet:'veg',allergens:['peanut'],city:'Bengaluru'}});
  assert.equal(signup.status,200);
  const login=await post('/api/auth/login',{email:'test@example.com',password:'safe-password'});
  assert.equal(login.status,200);
  assert.equal((await post('/api/auth/login',{email:'test@example.com',password:'wrong-password'})).status,401);
  const a=signup.data.token,b=await fresh();
  assert.equal((await post('/api/commerce/add_to_cart',{dish_id:'D0001'},a)).status,200);
  assert.equal((await request('/api/cart',{token:b})).data.items.length,0);
  assert.equal((await post('/api/commerce/add_to_cart',{dish_id:'D0002'},a)).status,400);
});
test('checkout is bound to user, cart and one use; high totals need a second preview',async()=>{
  const a=await fresh(),b=await fresh();
  assert.equal((await post('/api/commerce/place_order',{confirmation_id:'fake'},a)).status,400);
  await post('/api/commerce/add_to_cart',{dish_id:'D0001',quantity:6},a);
  const p=(await post('/api/commerce/preview_order',{},a)).data;
  assert.equal(p.requires_extra_confirmation,true);
  assert.equal((await post('/api/commerce/place_order',{confirmation_id:p.confirmation_id},b)).status,400);
  assert.equal((await post('/api/commerce/place_order',{confirmation_id:p.confirmation_id},a)).status,400);
  const q=(await post('/api/commerce/preview_order',{acknowledge_high_total:true},a)).data;
  await post('/api/commerce/add_to_cart',{dish_id:'D0001',quantity:1},a);
  assert.equal((await post('/api/commerce/place_order',{confirmation_id:q.confirmation_id},a)).status,400);
  const r=(await post('/api/commerce/preview_order',{acknowledge_high_total:true},a)).data;
  const order=await post('/api/commerce/place_order',{confirmation_id:r.confirmation_id},a);
  assert.equal(order.data.status,'PLACED');
  assert.equal((await post('/api/commerce/place_order',{confirmation_id:r.confirmation_id},a)).status,400);
  assert.equal((await post('/api/commerce/track_order',{order_id:order.data.id},b)).status,404);
  assert.equal((await post('/api/commerce/cancel_order',{order_id:order.data.id},a)).data.status,'CANCELLED');
});
test('official MCP client discovers and calls typed tools with bearer auth',async()=>{
  const token=await fresh();
  assert.equal((await post('/mcp',{jsonrpc:'2.0',id:1,method:'initialize'})).status,401);
  const client=new Client({name:'integration-test',version:'1.0.0'});
  const transport=new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+token}}});
  await client.connect(transport);
  try {
    const list=await client.listTools();
    assert.deepEqual(list.tools.map(t=>t.name).sort(),['search_restaurants','get_menu','add_to_cart','view_cart','preview_order','place_order','track_order','cancel_order'].sort());
    assert.ok(list.tools.every(t=>t.inputSchema && t.outputSchema));
    const menu=await client.callTool({name:'get_menu',arguments:{restaurant_id:'R001'}});
    assert.equal(menu.structuredContent.restaurant.id,'R001');
    const bad=await client.callTool({name:'place_order',arguments:{confirmation_id:'not-valid'}});
    assert.equal(bad.isError,true);
  } finally {await client.close();}
});
test('Genie edits, confirms and handles unsafe requests',async()=>{
  const token=await fresh({diet:'veg',allergens:['peanut'],city:'Bengaluru',budget:1000});
  const refused=await turn(token,'Order chicken biryani');
  assert.equal(refused.kind,'refused');
  const first=await turn(token,'Find a spicy vegetarian meal under 350, no peanuts');
  assert.equal(first.kind,'preview');
  assert.ok(first.cart.items.every(d=>d.veg_type==='veg' && !d.allergens.includes('peanut')));
  const edit=await turn(token,'make it two');
  assert.equal(edit.kind,'clarify');
  assert.equal(edit.cart.items[0].quantity,1);
  const approvedBudget=await turn(token,'1000');
  assert.equal(approvedBudget.cart.items[0].quantity,2);
  const swap=await turn(token,'swap it for something less spicy');
  assert.equal(swap.kind,'preview');
  assert.ok(swap.cart.items.every(d=>!d.allergens.includes('peanut')));
  const done=await turn(token,'yes');
  assert.equal(done.kind,'ordered');
  assert.equal(done.cart.items.length,0);
});
test('closed restaurants and Jain restrictions are enforced in code',()=>{
  const user=store.createUser({profile:{diet:'jain',allergens:[],city:'Bengaluru'}},true).user.id;
  const nonJain=store.dishes.find(d=>d.restaurant_id==='R001' && !d.jain_friendly);
  assert.throws(()=>store.add(user,nonJain.id),/diet or allergens/);
  const closed=store.restaurants.find(r=>!r.is_open);
  const closedUser=store.createUser({profile:{diet:'nonveg',allergens:[],city:closed.city}},true).user.id;
  const dish=store.dishes.find(d=>d.restaurant_id===closed.id);
  assert.throws(()=>store.add(closedUser,dish.id),/closed/);
});
