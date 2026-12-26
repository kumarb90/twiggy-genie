import { DurableObject } from 'cloudflare:workers';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { setStorage } from './database.js';
import * as store from './generated/store.js';
import { makeMcp, callTool, definitions } from './generated/tools.js';
import { chat } from './generated/agent.js';

const json=(data,status=200,headers={})=>Response.json(data,{status,headers});
const cookie=token=>'twiggy_session='+token+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000';
const encoder=new TextEncoder();
function events(run) {
  const stream=new ReadableStream({
    async start(controller) {
      const emit=e=>{try{controller.enqueue(encoder.encode('data: '+JSON.stringify(e)+'\n\n'));}catch{}};
      try { await run(emit); } catch(e) { emit({type:'error',error:e.message}); }
      try {controller.close();}catch{}
    }
  });
  return new Response(stream,{headers:{'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform'}});
}
export class Commerce extends DurableObject {
  constructor(ctx,env) { super(ctx,env); setStorage(ctx.storage); }
  async fetch(request) {
    try {
      const url=new URL(request.url), path=url.pathname, method=request.method;
      const origin=request.headers.get('Origin');
      if(origin && new URL(origin).host!==url.host) return json({error:'Origin not allowed'},403);
      if(path==='/health') return json({ok:true});
      const bearer=request.headers.get('Authorization')?.match(/^Bearer (.+)$/i)?.[1];
      const token=bearer || request.headers.get('Cookie')?.split(';').map(s=>s.trim()).find(s=>s.startsWith('twiggy_session='))?.slice(15);
      const uid=store.authenticate(token);
      const body=()=>request.json();
      if(method==='POST' && ['/api/auth/signup','/api/auth/login','/api/guest'].includes(path)) {
        const b=path==='/api/guest' ? {} : await body();
        const session=path==='/api/auth/signup' ? store.createUser(b) :
          path==='/api/auth/login' ? store.login(b.email,b.password) : store.createUser({name:'Guest',profile:{}},true);
        return json(session,200,{'Set-Cookie':cookie(session.token)});
      }
      if(method==='POST' && path==='/api/eval/token') return json({token:store.createUser({profile:await body()},true).token});
      if(method==='POST' && path==='/api/auth/logout') {
        store.logout(token);return json({ok:true},200,{'Set-Cookie':'twiggy_session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0'});
      }
      if(!uid || (path==='/mcp' && !bearer)) return json({error:'Sign in or supply a bearer token'},401);
      if(path==='/mcp') {
        if(method!=='POST') return json({error:'Stateless MCP accepts POST'},405,{Allow:'POST'});
        const server=makeMcp(uid);
        const transport=new WebStandardStreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
        await server.connect(transport);
        try { return await transport.handleRequest(request); } finally { await server.close(); }
      }
      if(method==='GET' && path==='/api/me') return json(store.getUser(uid));
      if(method==='GET' && path==='/api/chat/history') return json({messages:store.getState(uid).history || []});
      if(method==='PATCH' && path==='/api/profile') return json(store.updateProfile(uid,await body()));
      if(method==='GET' && path==='/api/cart') return json(store.cart(uid));
      if(method==='DELETE' && path==='/api/cart') return json(store.clearCart(uid));
      if(method==='PATCH' && path.startsWith('/api/cart/')) return json(store.setQuantity(uid,path.split('/').pop(),(await body()).quantity));
      if(method==='GET' && path==='/api/orders') return json({orders:store.orders(uid)});
      if(method==='GET' && path==='/api/tools') return json({tools:Object.keys(definitions)});
      if(method==='POST' && path.startsWith('/api/commerce/')) return json(callTool(uid,path.split('/').pop(),await body()));
      if(method==='POST' && path==='/api/chat') {
        const {message}=await body();
        if(typeof message!=='string' || !message.trim() || message.length>1500) return json({error:'Invalid message'},400);
        return events(async emit=>{
          const result=await chat(uid,message,e=>{if(e.type==='tool') emit(e);});
          for(const part of result.reply.match(/.{1,32}(?:\s|$)|.{1,32}/gu) || []) emit({type:'delta',text:part});
          emit({type:'done',...result});
        });
      }
      const match=path.match(/^\/api\/orders\/([^/]+)\/events$/);
      if(method==='GET' && match) {
        store.order(uid,match[1]);
        return events(async emit=>{
          let last='';
          for(let i=0;i<45;i++) {
            const o=store.order(uid,match[1]);
            if(o.status!==last) {emit(o);last=o.status;}
            if(['DELIVERED','CANCELLED'].includes(last)) break;
            await new Promise(resolve=>setTimeout(resolve,1000));
          }
        });
      }
      return json({error:'Not found'},404);
    } catch(e) {
      return json({error:e.status || e.name==='ZodError' ? e.message : 'Request failed'},e.status || 400);
    }
  }
}
export default {
  async fetch(request,env) {
    const path=new URL(request.url).pathname;
    if(path==='/health' || path==='/mcp' || path.startsWith('/api/')) {
      // One SQLite database preserves account uniqueness and atomic checkout.
      const stub=env.COMMERCE.get(env.COMMERCE.idFromName('twiggy-commerce-v1'));
      return stub.fetch(request);
    }
    return env.ASSETS.fetch(request);
  }
};
