import { mkdir, writeFile } from 'node:fs/promises';
const ids = [7340645,7340648,7341080,7341534];
const teams = await Promise.all(ids.map(async id => {
 const source = 'https://www.holdet.dk/api/fantasy/fantasyteams/'+id+'/history';
 const r = await fetch(source,{signal:AbortSignal.timeout(20000),headers:{Accept:'application/json'}});
 if(!r.ok) throw Error(id+': HTTP '+r.status);
 const d=await r.json();
 if(!Array.isArray(d.items)||!d.items.length||d.pageInfo?.hasNextPage||!d.items.every(x=>x.fantasyTeamId===id&&Number.isFinite(x.assets?.value)&&Number.isFinite(x.round))) throw Error('Invalid history '+id);
 return {id,source,history:d.items.sort((a,b)=>a.round-b.round)};
}));
await mkdir('public/data',{recursive:true});
await writeFile('public/data/history.json',JSON.stringify({updatedAt:new Date().toISOString(),teams},null,2));
console.log('Verified all four teams');
