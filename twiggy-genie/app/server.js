import express from 'express';
import fs from 'fs';
import crypto from 'crypto';
import {z} from 'zod';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';

const load=n=>JSON.parse(fs.readFileSync(new URL(`./data/${n}.json`,import.meta.url)));
const R=new Map(load('restaurants').map(r=>[r.id,r])), D=new Map(load('dishes').map(d=>[d.id,d]));
const users=new Map(), confirms=new Map(), orders=new Map();
const SPEED=+process.env.SPEED_KMPH||25, STEP=+process.env.STEP_MS||30000;
const fail=m=>{throw new Error(m)};
const ALIAS={peanuts:['peanut'],groundnut:['peanut'],milk:['dairy'],lactose:['dairy'],nuts:['peanut','tree_nut'],'tree nuts':['tree_nut'],wheat:['gluten'],eggs:['egg'],soya:['soy'],prawn:['shellfish']};
const KNOWN=['gluten','tree_nut','peanut','soy','dairy','egg','shellfish'];
const norm=a=>a.flatMap(x=>{x=x.toLowerCase().trim();const v=ALIAS[x]||[x];if(v.some(i=>!KNOWN.includes(i)))fail(`Unknown allergen: ${x}`);return v});
const dietOk=(diet,d)=>diet==='nonveg'||(diet==='eggetarian'?['veg','egg'].includes(d.veg_type):d.veg_type==='veg'&&(diet!=='jain'||d.jain_friendly===true));
const unsafe=(u,d)=>!dietOk(u.diet,d)?`breaks ${u.diet} diet`:!Array.isArray(d.allergens)?'allergens unknown':d.allergens.some(a=>u.allergens.includes(a)||(a==='egg'&&u.allergens.includes('egg')))?'contains your allergen':null;

// Without coordinates, the city centre of its restaurants is used and flagged as an estimate.
function eta(u,r,prep){
  let {lat,lng}=u; const estimate=lat==null||lng==null;
  if(estimate){const c=[...R.values()].filter(x=>x.city===u.city);if(!c.length)fail('Unsupported city');lat=c.reduce((s,x)=>s+x.lat,0)/c.length;lng=c.reduce((s,x)=>s+x.lng,0)/c.length}
  const q=Math.PI/180, h=Math.sin((r.lat-lat)*q/2)**2+Math.cos(lat*q)*Math.cos(r.lat*q)*Math.sin((r.lng-lng)*q/2)**2;
  const km=12742*Math.asin(Math.sqrt(h)), travel=Math.ceil(km/SPEED*60);
  return {distance_km:+km.toFixed(1),prep_minutes:prep,travel_minutes:travel,eta_minutes:prep+travel,estimate};
}
const open=r=>r.is_open||fail('Restaurant is closed'); // is_open is the dataset's availability flag
const info=({id,name,city,cuisine,rating,is_open,price_band})=>({id,name,city,cuisine,rating,is_open,price_band}); // description deliberately omitted (untrusted)

function cartView(u){
  const items=[...u.cart].map(([id,quantity])=>{const d=D.get(id);return{dish_id:id,name:d.name,quantity,unit_price:d.price,item_total:d.price*quantity}});
  const total=items.reduce((s,i)=>s+i.item_total,0);
  const r=items.length?R.get(D.get(items[0].dish_id).restaurant_id):null;
  return {restaurant:r&&info(r),items,total,delivery:r&&eta(u,r,Math.max(...items.map(i=>D.get(i.dish_id).prep_minutes)))};
}
function validate(u){
  const c=cartView(u);if(!c.items.length)fail('Cart is empty');open(R.get(c.restaurant.id));
  for(const i of c.items){const why=unsafe(u,D.get(i.dish_id));if(why)fail(`${i.name}: ${why}`)}
  if(u.budget&&c.total>u.budget)fail(`Total ₹${c.total} exceeds budget ₹${u.budget}`);
  return c;
}
const hash=c=>crypto.createHash('sha256').update(JSON.stringify([c.items,c.total])).digest('hex');
const FLOW=['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED'];
function own(u,id){const o=orders.get(id);if(!o||o.user!==u.id)fail('Order not found');return o}
function track(o){const n=Math.min(4,Math.floor(((o.cancelled||Date.now())-o.at)/STEP));const {user,at,cancelled,...rest}=o;
  return {...rest,status:cancelled?'CANCELLED':FLOW[n],history:FLOW.slice(0,n+1).map((s,i)=>({status:s,at:new Date(at+i*STEP).toISOString()}))}}

const id=z.string(), tools={
 search_restaurants:[{city:id.optional(),cuisine:id.optional(),diet:z.enum(['veg','jain','eggetarian','nonveg']).optional(),budget:z.number().positive().optional(),minimum_rating:z.number().optional(),maximum_eta:z.number().optional(),spice_level:z.number().min(0).max(5).optional()},(u,a)=>{
   const city=a.city||u.city;
   return [...R.values()].filter(r=>r.is_open&&r.city.toLowerCase()===city.toLowerCase()&&(!a.cuisine||r.cuisine.toLowerCase()===a.cuisine.toLowerCase())&&r.rating>=(a.minimum_rating||0)).flatMap(r=>{
     const m=[...D.values()].filter(d=>d.restaurant_id===r.id&&!unsafe(u,d)&&(!a.diet||dietOk(a.diet,d))&&d.price<=Math.min(a.budget||1e9,u.budget||1e9)&&(a.spice_level==null||d.spice_level>=a.spice_level)).map(d=>({d,e:eta({...u,city:r.city},r,d.prep_minutes)})).filter(x=>x.e.eta_minutes<=(a.maximum_eta||1e9));
     return m.length?[{...info(r),matching_dishes:m.length,fastest_eta:Math.min(...m.map(x=>x.e.eta_minutes)),eta_is_estimate:m[0].e.estimate}]:[];
   }).sort((a,b)=>b.rating-a.rating).slice(0,20)}],
 get_menu:[{restaurant_id:id},(u,a)=>{const r=R.get(a.restaurant_id)||fail('Restaurant not found');return{restaurant:info(r),dishes:[...D.values()].filter(d=>d.restaurant_id===r.id).map(d=>({...d,blocked_reason:unsafe(u,d)}))}}],
 add_to_cart:[{dish_id:id,quantity:z.number().int().min(-20).max(20).refine(n=>n!==0)},(u,a)=>{
   const d=D.get(a.dish_id)||fail('Dish not found');const q=(u.cart.get(d.id)||0)+a.quantity;
   if(q>20)fail('Maximum 20 per dish');
   if(q<=0){u.cart.delete(d.id);return cartView(u)}
   if(a.quantity>0){open(R.get(d.restaurant_id));const why=unsafe(u,d);if(why)fail(why);const f=u.cart.keys().next().value;if(f&&D.get(f).restaurant_id!==d.restaurant_id)fail('Cart has another restaurant; remove those items first (negative quantity)')}
   u.cart.set(d.id,q);return cartView(u)}],
 view_cart:[{},u=>cartView(u)],
 preview_order:[{},u=>{const c=validate(u),confirmation_id=crypto.randomUUID();confirms.set(confirmation_id,{user:u.id,hash:hash(c),total:c.total,expires:Date.now()+3e5,used:false});
   return{confirmation_id,expires_in_seconds:300,...c,needs_extra_approval:c.total>2000,note:'Show this to the user and wait for an explicit yes.'}}],
 place_order:[{confirmation_id:id,approved_amount:z.number().optional()},(u,a)=>{
   const k=confirms.get(a.confirmation_id);if(!k||k.user!==u.id)fail('Invalid confirmation ID');if(k.used)fail('Confirmation already used');if(Date.now()>k.expires)fail('Confirmation expired');
   const c=validate(u);if(hash(c)!==k.hash)fail('Cart changed; preview again');
   if(c.total>2000&&a.approved_amount!==k.total)fail(`Over ₹2000: ask the user, then send approved_amount=${k.total}`);
   k.used=true;const o={order_id:crypto.randomUUID(),user:u.id,at:Date.now(),...c};orders.set(o.order_id,o);u.cart.clear();return track(o)}],
 track_order:[{order_id:id},(u,a)=>track(own(u,a.order_id))],
 cancel_order:[{order_id:id},(u,a)=>{const o=own(u,a.order_id);if(!['PLACED','ACCEPTED'].includes(track(o).status))fail('Can no longer be cancelled');o.cancelled=Date.now();return track(o)}]
};

const app=express();app.use(express.json({limit:'20kb'}));app.use(express.static(new URL('./public',import.meta.url).pathname));
app.get('/health',(q,s)=>s.json({ok:true,restaurants:R.size,dishes:D.size}));
app.post('/api/eval/token',(q,s)=>{try{
  const p=z.object({diet:z.enum(['veg','jain','eggetarian','nonveg']),allergens:z.array(z.string()),city:z.string(),budget:z.number().positive().optional(),lat:z.number().optional(),lng:z.number().optional()}).parse(q.body);
  const token=crypto.randomBytes(32).toString('hex');users.set(token,{...p,allergens:norm(p.allergens),id:crypto.randomUUID(),cart:new Map()});s.json({token})
}catch(e){s.status(400).json({error:e.message})}});
const auth=(q,s,next)=>{q.user=users.get(q.headers.authorization?.replace(/^Bearer /,''));q.user?next():s.status(401).json({error:'Invalid token'})};
app.post('/api/tools/:name',auth,(q,s)=>{try{const t=Object.hasOwn(tools,q.params.name)?tools[q.params.name]:fail('Unknown tool');s.json(t[1](q.user,z.object(t[0]).strict().parse(q.body)))}catch(e){s.status(400).json({error:e.message})}});
app.all('/mcp',auth,async(q,s)=>{
  const m=new McpServer({name:'twiggy',version:'1.0.0'});
  for(const [name,[shape,fn]] of Object.entries(tools))m.tool(name,name.replaceAll('_',' '),shape,async a=>{try{return{content:[{type:'text',text:JSON.stringify(fn(q.user,a))}]}}catch(e){return{isError:true,content:[{type:'text',text:e.message}]}}});
  const t=new StreamableHTTPServerTransport({sessionIdGenerator:undefined});s.on('close',()=>{t.close();m.close()});
  await m.connect(t);await t.handleRequest(q,s,q.body);
});
app.listen(process.env.PORT||3000,()=>console.log('Twiggy Genie on',process.env.PORT||3000));
