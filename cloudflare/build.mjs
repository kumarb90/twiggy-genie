import {readFileSync,writeFileSync,mkdirSync,copyFileSync} from 'node:fs';
const out=new URL('./generated/',import.meta.url);
mkdirSync(out,{recursive:true});
let source=readFileSync(new URL('../src/store.js',import.meta.url),'utf8');
source=source.replace("import { DatabaseSync } from 'node:sqlite';","import { db } from '../database.js';");
source=source.replace("import { readFileSync, mkdirSync } from 'node:fs';",'');
source=source.replace("import { dirname, resolve } from 'node:path';",'');
const start=source.indexOf('const data =');
const end=source.indexOf('const restaurantMap');
source=source.slice(0,start)+
  "import restaurantsData from '../../data/twiggy_genie_v1/restaurants.json';\n"+
  "import dishesData from '../../data/twiggy_genie_v1/dishes.json';\n"+
  "export const restaurants=restaurantsData, dishes=dishesData;\n"+source.slice(end);
const a=source.indexOf('const path =');
const b=source.indexOf('db.exec(');
source=source.slice(0,a)+source.slice(b);
source=source.replace('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;','');
const t=source.indexOf('function transaction(fn)');
const u=source.indexOf('const cities',t);
source=source.slice(0,t)+"function transaction(fn) { return db.transaction(fn); }\n"+source.slice(u);
writeFileSync(new URL('store.js',out),source);
for(const file of ['agent.js','tools.js']) copyFileSync(new URL('../src/'+file,import.meta.url),new URL(file,out));
