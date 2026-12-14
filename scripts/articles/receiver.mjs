// The timer is a single writer. Its durable catalog contains approved revisions only.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { factoryArticle } from './factory.mjs';
import { distribution } from './distribution.mjs';
import { SITE_ORIGIN, renderArticlePage, renderListRow, renderSitemapUrl } from './lib.mjs';

const idPattern = /^V-\d{6}-ART-\d+$/;
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const hash = data => createHash('sha256').update(data).digest('hex');
const check = (ok, message) => { if (!ok) throw new Error(message); };
const text = v => typeof v === 'string' && v.trim().length > 0 && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(v);
const here = (dir,file) => path.join(dir,file);
function directory(dir) {
  check(fs.lstatSync(dir).isDirectory(), 'Expected directory');
  return dir;
}
function read(file, limit = 1024 * 1024) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const s = fs.fstatSync(fd);
    check(s.isFile() && s.size <= limit, 'Unexpected file');
    return fs.readFileSync(fd);
  } finally { fs.closeSync(fd); }
}
function write(file, data, mode = 0o644) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp,data,{flag:'wx',mode});
    fs.renameSync(tmp,file);
  } finally { fs.rmSync(tmp,{force:true}); }
}
function asQueueUser(uid, fn) {
  if (uid === undefined) return fn();
  process.seteuid(uid);
  try { return fn(); } finally { process.seteuid(0); }
}
function ingest(spool, id, known) {
  const dir = directory(here(spool,id));
  const draft = here(dir,'article.json');
  if (!fs.existsSync(draft)) return;
  const raw = read(draft);
  const a = JSON.parse(raw);
  const {revision,slug,title,tag,description,blocks,sources} = a;
  if (!['review','approved'].includes(a.status) || a.reviewedByEditor!==true) return;
  check(id===a.id && Number.isSafeInteger(revision) && revision>0,'Bad identity');
  const vote = here(dir,'decision-'+revision+'.json');
  if (!fs.existsSync(vote)) return;
  const d = JSON.parse(read(vote));
  if (d.action!=='approve') return;
  check(d.id===id && d.revision===revision && d.hash===hash(raw) && Number.isFinite(Date.parse(d.at)) && Date.parse(d.at)<=Date.now(), 'Invalid approval');
  if(known && known.hash===d.hash) return {entry:known};
  check([title,tag,description,slug].every(text) && slugPattern.test(slug) && slug.length<=150,'Bad metadata');
  check(Array.isArray(sources) && sources.length>0 && sources.every(s=>text(s.title)&&text(s.url)), 'Missing sources');
  const media = new Map();
  check(Array.isArray(blocks) && blocks.length<=500 && blocks.some((b,i)=>b.type==='image' &&
    blocks.slice(0,i).some(v=>v.type==='p') && blocks.slice(i+1).some(v=>v.type==='p')), 'Missing inline photo');
  const content = {id,revision,slug,title,category:tag,description,author:'Вернатун',publish_at:new Date(Date.parse(d.at)+10800000).toISOString().slice(0,10)+'T00:00:00+03:00',
    blocks:blocks.map(b=>{
      if (b.type!=='image') {
        check(['h2','p','h3'].includes(b.type) && text(b.text), 'Bad paragraph');
        return {type:b.type,text:b.text};
      }
      check(text(b.alt) && text(b.rights), 'Missing photo credits');
      const src = b.file || b.url;
      if (!b.file && typeof src==='string' && src.startsWith('https://')) return b;
      const match = /^media\/([A-Za-z0-9_-]{1,128}\.(jpe?g|png|webp))$/i.exec(src);
      check(match,'Bad picture path');
      const bytes = read(here(directory(here(dir,'media')),match[1]),10*1024*1024);
      check(bytes.length>12 && hash(bytes)===b.sha256,'Photo changed after approval');
      const ext = match[2].toLowerCase();
      check(ext==='png' ? bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a' :
        ext==='webp' ? bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WEBP' :
          bytes.subarray(0,3).toString('hex')==='ffd8ff', 'Image bytes mismatch');
      const name='photo-'+b.sha256+'.'+ext;
      media.set(name,bytes);
      return {type:'image',alt:b.alt,rights:b.rights,url:SITE_ORIGIN+'/articles/'+name};
    }), sources,telegram:{enabled:false,teaser:description},dzen:true,
    cta:{url:SITE_ORIGIN+'/schedule',label:'Расписание встреч Вернатуна'}};
  renderArticlePage(factoryArticle(content)); // Fully validate URLs and markup before recording.
  return {entry:{content,hash:d.hash,files:[...media.keys()]},media};
}

function insert(file, start, end, inner) {
  const old=read(file,16*1024*1024).toString();
  const s=old.indexOf(start);
  check(s>=0, 'Missing insertion marker: '+path.basename(file));
  const pos=s+start.length;
  const tail=old.indexOf(end,pos);
  const next=old.slice(0,pos)+'\n'+inner+'\n'+end+old.slice(tail<0?pos:tail+end.length);
  if (next!==old) write(file,next);
}
function publish(web, state, entries) {
  const out=directory(here(web,'articles'));
  const index=here(out,'releases.json');
  const feed=here(out,'rss.xml');
  const manifest=JSON.parse(read(index,8*1024*1024));
  check(manifest.version===1 && Array.isArray(manifest.articles),'No releases feed');
  const items=entries.map(e=>factoryArticle(e.content));
  const {rss,releases}=distribution(items);
  check(releases.articles.length===items.length,'Unexpected date');
  for(const [i,entry] of entries.entries()){
    for(const name of entry.files){
      check(/^photo-[0-9a-f]{64}\.(jpe?g|png|webp)$/.test(name),'Bad archived media');
      const target=here(out,name);
      if (!fs.existsSync(target)) {
        const bytes=read(here(state,name),10*1024*1024);
        check(hash(bytes)===name.slice(6,70),'Corrupt media archive');
        write(target,bytes);
      }
    }
    const target=here(out,entry.content.slug+'.html');
    const html=renderArticlePage(items[i]);
    if (!fs.existsSync(target) || read(target).toString()!==html) write(target,html);
  }
  insert(here(web,'sitemap.xml'),'<!-- ARTICLES:START -->','<!-- VERNATUN:SPOOL:END -->',items.map(a=>renderSitemapUrl(a.data)).join('\n'));
  insert(here(web,'articles.html'),'<!-- ARTICLES:START -->','<!-- VERNATUN:SPOOL:END -->',items.map(a=>renderListRow(a.data)).join('\n'));
  const inner=rss.slice(rss.indexOf('<item>'),rss.indexOf('</channel>'));
  insert(feed,'</language>','<!-- VERNATUN:SPOOL:END -->',inner);
  const next=JSON.stringify({...manifest,articles:[
    ...releases.articles.map(row=>({...row,origin:'telegram-review'})),
    ...manifest.articles.filter(row=>row.origin!=='telegram-review')
  ]})+'\n';
  if (read(index,8*1024*1024).toString()!==next) write(index,next);
  return releases.articles;
}

async function verify(url, expected) {
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(12000),headers:{'Cache-Control':'no-cache'}});
  check(response.ok && hash(Buffer.from(await response.arrayBuffer()))===expected,'Live page differs, will verify again');
}

export async function receive({spool,state,web,uid,verifyPage=verify}) {
  directory(spool); directory(state);
  const root=fs.realpathSync(web);
  directory(here(root,'articles'));
  const catalog=here(state,'catalog.json');
  const entries=fs.existsSync(catalog)?JSON.parse(read(catalog,64*1024*1024)):[];
  const problems=[];
  const pending=[];
  for(const id of fs.readdirSync(spool).filter(n=>idPattern.test(n))){
    try {
      const previous=entries.find(e=>e.content.id===id);
      const candidate=asQueueUser(uid,()=>ingest(spool,id,previous));
      if (!candidate) continue;
      const {entry,media}=candidate;
      const {slug,revision}=entry.content;
      if(previous) {
        check(previous.content.slug===slug && revision>=previous.content.revision,'Published identity conflict');
        if(revision===previous.content.revision) check(previous.hash===entry.hash,'Conflicting revision');
      } else {
        check(!entries.some(e=>e.content.slug===slug) && !fs.existsSync(here(root,'articles/'+slug+'.html')),'Slug already assigned');
      }
      if(!previous || previous.hash!==entry.hash) {
        for(const [name,bytes] of media) write(here(state,name),bytes,0o600);
        const next=[entry,...entries.filter(e=>e!==previous)];
        write(catalog,JSON.stringify(next),0o600);
        entries.splice(0,entries.length,...next);
      }
      const receipt=here(spool,id+'/site-'+revision+'.json');
      if(!fs.existsSync(receipt)) pending.push({id,entry,receipt});
    } catch(e){problems.push(id+': '+e.message);}
  }
  if(!entries.length) return {count:0,problems};
  const pages=publish(root,state,entries);
  for(const {id,entry,receipt} of pending){
    try {
      const {url,pageSha256}=pages.find(p=>p.slug===entry.content.slug);
      await verifyPage(url,pageSha256);
      for(const name of entry.files) await verifyPage(SITE_ORIGIN+'/articles/'+name,name.slice(6,70));
      check(fs.realpathSync(web)===root,'Site release moved');
      asQueueUser(uid,()=>{
        const dir=directory(here(spool,id));
        check(hash(read(here(dir,'article.json')))===entry.hash,'Newer revision in progress');
        write(receipt,JSON.stringify({id,revision:entry.content.revision,url,hash:entry.hash,images:entry.content.blocks.filter(b=>b.type==='image').map(b=>b.url),at:new Date().toISOString()})+'\n',0o640);
      });
    } catch(e){problems.push(id+': '+e.message);}
  }
  return {count:entries.length,problems};
}

if(process.argv[1] && import.meta.url===pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const uid=Number(process.argv[2]);
  check(Number.isSafeInteger(uid) && uid>0,'Expected queue uid');
  const web='/var/www/vernatunspeakclub.com';
  check(fs.realpathSync(web).startsWith('/opt/vernatun-web/releases/'),'Unexpected live root');
  const result=await receive({spool:'/var/lib/vernatun-articles',state:'/var/lib/vernatun-site-publisher',web,uid});
  console.log('ARTICLE_RECEIVER',result.count,'published,',result.problems.length,'blocked');
  if(result.problems.length) { console.error(result.problems.join('\n')); process.exitCode=1; }
}
