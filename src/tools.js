import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as store from './store.js';

const text=z.string().min(1).max(150);
const number=z.number().nonnegative();
const qty=z.number().int().min(0).max(20);
const restaurant=z.object({id:text,name:text,city:text,cuisine:text,rating:number,is_open:z.boolean()});
const dish=z.object({id:text,restaurant_id:text,name:text,veg_type:z.enum(['veg','egg','nonveg']),
  jain_friendly:z.boolean(),spice_level:number,allergens:z.array(text),price:number,prep_minutes:number,rating:number});
const item=dish.extend({quantity:qty,subtotal:number});
const cartSchema=z.object({items:z.array(item),restaurant:z.object({id:text,name:text,is_open:z.boolean()}).nullable(),total:number});
const orderSchema=z.object({id:text,restaurant_id:text,restaurant_name:text,items:z.array(item),total:number,
  created_at:number,status:z.enum(['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED'])});
const empty=z.object({});
export const definitions={
  search_restaurants:{
    description:'Find restaurants in the user city with safe dishes. Price is per dish; ETA includes prep and travel.',
    input:z.object({city:text.optional(),cuisine:text.optional(),name:text.optional(),dish_query:text.optional(),
      dish_terms:z.array(text).max(5).optional(),category:z.enum(['dessert']).optional(),veg:z.boolean().optional(),
      max_price:number.optional(),min_rating:z.number().min(0).max(5).optional(),max_eta:number.optional(),
      min_spice:z.number().min(1).max(5).optional(),max_spice:z.number().min(1).max(5).optional(),
      exclude_allergens:z.array(text).max(30).optional(),open_only:z.boolean().optional(),limit:z.number().int().min(1).max(100).optional()}),
    output:z.object({restaurants:z.array(restaurant.extend({min_price:number,distance_km:number,eta_minutes:number}))}),
    run:(u,a)=>({restaurants:store.search(u,a)})
  },
  get_menu:{
    description:'Read menu and availability for a restaurant in the user city.',
    input:z.object({restaurant_id:text}),
    output:z.object({restaurant,dishes:z.array(dish.extend({distance_km:number,eta_minutes:number,available:z.boolean()}))}),
    run:(u,a)=>store.menu(u,a.restaurant_id)
  },
  add_to_cart:{
    description:'Add a safe dish. Set set_quantity to true to change an existing quantity (0 removes it). Use replace_dish_id to swap an item.',
    input:z.object({dish_id:text,quantity:qty.optional(),set_quantity:z.boolean().optional(),replace_dish_id:text.optional()}),
    output:cartSchema,
    run:(u,a)=>a.set_quantity ? store.setQuantity(u,a.dish_id,a.quantity ?? 1) : store.add(u,a.dish_id,a.quantity ?? 1,a.replace_dish_id)
  },
  view_cart:{description:'Read the current user cart.',input:empty,output:cartSchema,run:u=>store.cart(u)},
  preview_order:{
    description:'Preview the exact cart and issue a two minute confirmation id. Only acknowledge a total above ₹2,000 after asking the user again.',
    input:z.object({acknowledge_high_total:z.boolean().optional()}),
    output:cartSchema.extend({confirmation_id:text,expires_at:number,requires_extra_confirmation:z.boolean()}),
    run:(u,a)=>store.preview(u,a.acknowledge_high_total || false)
  },
  place_order:{
    description:'Place the previewed order only after the user explicitly confirms. Requires the unexpired confirmation id.',
    input:z.object({confirmation_id:text}),output:orderSchema,run:(u,a)=>store.place(u,a.confirmation_id)
  },
  track_order:{description:'Get the current status of an order belonging to this user.',
    input:z.object({order_id:text}),output:orderSchema,run:(u,a)=>store.order(u,a.order_id)},
  cancel_order:{description:'Cancel a user order before it is out for delivery.',
    input:z.object({order_id:text}),output:orderSchema,run:(u,a)=>store.cancel(u,a.order_id)}
};
export function callTool(uid,name,args={}) {
  const d=definitions[name];
  if (!d) throw new store.Problem('Unknown tool',404);
  const result=d.run(uid,d.input.parse(args));
  return d.output.parse(result);
}
export function makeMcp(uid) {
  const server=new McpServer({name:'twiggy-genie',version:'1.0.0'});
  for (const [name,d] of Object.entries(definitions)) {
    server.registerTool(name,{description:d.description,inputSchema:d.input,outputSchema:d.output,
      annotations:{readOnlyHint:['search_restaurants','get_menu','view_cart','track_order'].includes(name)}},
    async args=>{
      try {
        const result=callTool(uid,name,args);
        return {content:[{type:'text',text:JSON.stringify(result)}],structuredContent:result};
      } catch(e) {
        return {isError:true,content:[{type:'text',text:e instanceof store.Problem ? e.message : 'Invalid input or operation'}]};
      }
    });
  }
  return server;
}
