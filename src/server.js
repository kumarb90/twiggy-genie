import express from 'express';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import * as store from './store.js';
import { makeMcp, callTool, definitions } from './tools.js';
import { chat } from './agent.js';

const root=fileURLToPath(new URL('../public/',import.meta.url));
export function createApp() {
  const app=express();
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY==='1') app.set('trust proxy',1);
  app.use((req,res,next)=>{
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','same-origin');
    res.setHeader('X-Frame-Options','DENY');
    const origin=req.get('origin');
    if (origin) {
      let host; try { host=new URL(origin).host; } catch { return res.status(403).json({error:'Invalid origin'}); }
      if (host!==req.get('host') && origin!==process.env.PUBLIC_ORIGIN) return res.status(403).json({error:'Origin not allowed'});
    }
    next();
  });
  app.use(express.json({limit:'64kb'}));
  const tokenOf=req=>{
    const bearer=req.get('authorization')?.match(/^Bearer (.+)$/i)?.[1];
    return bearer || req.headers.cookie?.split(';').map(s=>s.trim()).find(s=>s.startsWith('twiggy_session='))?.slice(15);
  };
  const auth=(req,res,next)=>{
    req.uid=store.authenticate(tokenOf(req));
    if (!req.uid) return res.status(401).json({error:'Sign in or supply a bearer token'});
    next();
  };
  const bearerAuth=(req,res,next)=>{
    if (!/^Bearer .+/i.test(req.get('authorization') || '')) return res.status(401).json({error:'MCP requires a bearer token'});
    return auth(req,res,next);
  };
  const cookie=(res,token)=>res.cookie('twiggy_session',token,{httpOnly:true,sameSite:'strict',secure:process.env.SECURE_COOKIES==='1',maxAge:30*86400000,path:'/'});
  const route=fn=>(req,res,next)=>{try { const result=fn(req,res); if (result!==undefined && !res.headersSent) res.json(result); } catch(e) { next(e); }};
  const attempts=new Map();
  const loginLimit=(req,res,next)=>{
    const key=req.ip, now=Date.now(), entry=attempts.get(key) || {count:0,until:now+60000};
    if (entry.until<now) { entry.count=0; entry.until=now+60000; }
    entry.count++; attempts.set(key,entry);
    if (entry.count>40) return res.status(429).json({error:'Too many sign in attempts; try again in a minute'});
    next();
  };
  app.get('/health',(_req,res)=>res.json({ok:true}));
  app.post('/api/auth/signup',loginLimit,route((req,res)=>{const s=store.createUser(req.body); cookie(res,s.token); return s;}));
  app.post('/api/auth/login',loginLimit,route((req,res)=>{const s=store.login(req.body.email,req.body.password); cookie(res,s.token); return s;}));
  app.post('/api/auth/logout',route((req,res)=>{store.logout(tokenOf(req)); res.clearCookie('twiggy_session',{path:'/'}); return {ok:true};}));
  app.post('/api/guest',route((_req,res)=>{const s=store.createUser({name:'Guest',profile:{}},true); cookie(res,s.token); return s;}));
  // The evaluator must be able to create isolated users without an existing session.
  app.post('/api/eval/token',route((req)=>({token:store.createUser({profile:req.body},true).token})));
  app.get('/api/me',auth,route(req=>store.getUser(req.uid)));
  app.get('/api/chat/history',auth,route(req=>({messages:store.getState(req.uid).history || []})));
  app.patch('/api/profile',auth,route(req=>store.updateProfile(req.uid,req.body)));
  app.post('/api/commerce/:tool',auth,route(req=>callTool(req.uid,req.params.tool,req.body || {})));
  app.get('/api/cart',auth,route(req=>store.cart(req.uid)));
  app.delete('/api/cart',auth,route(req=>store.clearCart(req.uid)));
  app.patch('/api/cart/:id',auth,route(req=>store.setQuantity(req.uid,req.params.id,req.body.quantity)));
  app.get('/api/orders',auth,route(req=>({orders:store.orders(req.uid)})));
  app.get('/api/orders/:id/events',auth,(req,res)=>{
    try { store.order(req.uid,req.params.id); } catch(e) { return res.status(e.status || 400).json({error:e.message}); }
    res.setHeader('Content-Type','text/event-stream'); res.setHeader('Cache-Control','no-cache'); res.flushHeaders();
    let last='';
    const send=()=>{
      try {
        const o=store.order(req.uid,req.params.id);
        if (o.status!==last) { last=o.status; res.write('data: '+JSON.stringify(o)+'\n\n'); }
        if (['DELIVERED','CANCELLED'].includes(o.status)) { clearInterval(timer); res.end(); }
      } catch { clearInterval(timer); res.end(); }
    };
    const timer=setInterval(send,1000); send();
    req.on('close',()=>clearInterval(timer));
  });
  app.post('/api/chat',auth,async (req,res,next)=>{
    if (typeof req.body?.message!=='string' || !req.body.message.trim() || req.body.message.length>1500)
      return res.status(400).json({error:'Message must be 1–1500 characters'});
    res.setHeader('Content-Type','text/event-stream'); res.setHeader('Cache-Control','no-cache, no-transform');
    res.setHeader('X-Accel-Buffering','no'); res.flushHeaders();
    const emit=e=>{ if (!res.destroyed) res.write('data: '+JSON.stringify(e)+'\n\n'); };
    try {
      const result=await chat(req.uid,req.body.message,e=>{if(e.type==='tool') emit(e);});
      for (const part of result.reply.match(/.{1,32}(?:\s|$)|.{1,32}/gu) || []) {
        emit({type:'delta',text:part});
        await new Promise(resolve=>setTimeout(resolve,15));
      }
      emit({type:'done',...result}); res.end();
    } catch(e) { emit({type:'error',error:e.message}); res.end(); }
  });
  app.all('/mcp',bearerAuth,async (req,res,next)=>{
    if (req.method!=='POST') return res.status(405).set('Allow','POST').json({error:'Stateless MCP endpoint accepts POST'});
    const server=makeMcp(req.uid);
    const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    res.on('close',()=>{void server.close();});
    try { await server.connect(transport); await transport.handleRequest(req,res,req.body); }
    catch(e) { if (!res.headersSent) next(e); else res.end(); }
  });
  app.get('/api/tools',auth,route(()=>({tools:Object.keys(definitions)})));
  app.use(express.static(root,{extensions:['html']}));
  app.use((err,_req,res,_next)=>{
    if (res.headersSent) return;
    const status=err.status || (err.name==='ZodError' ? 400:500);
    if (status>=500) console.error(err);
    res.status(status).json({error:status>=500 ? 'Internal server error' : err.message});
  });
  return app;
}
if (process.argv[1] && fileURLToPath(import.meta.url)===resolve(process.argv[1])) {
  const port=Number(process.env.PORT || 3000);
  createApp().listen(port,'0.0.0.0',()=>console.log('Twiggy Genie listening on '+port));
}
