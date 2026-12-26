import {spawn} from 'child_process';
import assert from 'assert';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const s=spawn('node',['server.js'],{env:{...process.env,PORT:'3999'}}),B='http://localhost:3999';
await new Promise(r=>s.stdout.once('data',r));
try{
 const {token}=await (await fetch(B+'/api/eval/token',{method:'POST',headers:{'content-type':'application/json'},body:'{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'})).json();
 const c=new Client({name:'t',version:'1'});await c.connect(new StreamableHTTPClientTransport(new URL(B+'/mcp'),{requestInit:{headers:{authorization:'Bearer '+token}}}));
 assert.equal((await c.listTools()).tools.length,8);
 const call=async(name,a={})=>{const r=await c.callTool({name,arguments:a});return r.isError?{error:r.content[0].text}:JSON.parse(r.content[0].text)};
 const [r]=await call('search_restaurants');const d=(await call('get_menu',{restaurant_id:r.id})).dishes;
 assert((await call('add_to_cart',{dish_id:d.find(x=>x.blocked_reason).id,quantity:1})).error);
 await call('add_to_cart',{dish_id:d.find(x=>!x.blocked_reason&&x.price<=500).id,quantity:1});
 assert((await call('place_order',{confirmation_id:'made-up'})).error);
 const p=await call('preview_order');assert((await call('place_order',{confirmation_id:p.confirmation_id})).order_id);
 assert((await call('place_order',{confirmation_id:p.confirmation_id})).error);
 assert.equal((await fetch(B+'/mcp',{method:'POST'})).status,401);
 console.log('PASS: token, 8 MCP tools, blocked dish, fake and reused confirmation, auth');await c.close();
}finally{s.kill()}
