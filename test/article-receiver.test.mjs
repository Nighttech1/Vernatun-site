import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {receive} from '../scripts/articles/receiver.mjs';

const sha = data => createHash('sha256').update(data).digest('hex');
function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'article-receiver-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const web=root+'/web', state=root+'/archive', spool=root+'/queue';
  const id='V-202612-ART-1401', dir=spool+'/'+id;
  const pic=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
  for(const name of [state,web+'/articles',dir+'/media']) fs.mkdirSync(name,{recursive:true});
  function resetWebsite(){
    fs.rmSync(web,{recursive:true});
    fs.mkdirSync(web+'/articles',{recursive:true});
    for(const file of ['articles.html','sitemap.xml'])fs.writeFileSync(web+'/'+file,'<!-- ARTICLES:START -->existing content<!-- ARTICLES:END -->');
    fs.writeFileSync(web+'/articles/releases.json','{"version":1,"articles":[{"slug":"older"}]}\n');
    fs.writeFileSync(web+'/articles/rss.xml','<rss><channel><language>ru</language><item>old</item></channel></rss>');
  }
  resetWebsite();
  fs.writeFileSync(dir+'/media/photo.png',pic);
  const a={id,status:'review',reviewedByEditor:true,title:'Поговорим & обсудим',tag:'Культура',description:'Описание',slug:'pilot',revision:1,
    blocks:[{type:'p',text:'<начало>'},{type:'image',url:'media/photo.png',sha256:sha(pic),alt:'Пейзаж',rights:'Клуб'},{type:'h2',text:'Заголовок'},{type:'p',text:'Конец'}],
    sources:[{title:'Архив',url:'https://example.org/'}]};
  function save(action='approve'){
    const raw=JSON.stringify(a);
    fs.writeFileSync(dir+'/article.json',raw);
    fs.writeFileSync(dir+'/decision-'+a.revision+'.json',JSON.stringify({id,revision:a.revision,hash:sha(raw),action,at:'2025-11-02T12:00:00Z'}));
  }
  async function verifyPage(url,digest){
    const p=new URL(url).pathname;
    assert.equal(sha(fs.readFileSync(web+p+(p.endsWith('/pilot')?'.html':''))),digest);
  }
  return {a,save,dir,web,resetWebsite,run:(v=verifyPage)=>receive({spool,state,web,verifyPage:v})};
}
test('feedback, changes after approval, unreviewed or replaced media never publish',async t=>{
  const {a,save,dir,run,web}=fixture(t);
  save('changes');assert.equal((await run()).count,0);
  save();fs.appendFileSync(dir+'/article.json','\n');assert.equal((await run()).count,0);
  a.reviewedByEditor=false;save();assert.equal((await run()).count,0);
  a.reviewedByEditor=true;save();fs.appendFileSync(dir+'/media/photo.png','x');assert.equal((await run()).count,0);
  a.blocks[1].url='media/../article.json';save();assert.equal((await run()).count,0);
  assert.ok(!fs.existsSync(web+'/articles/pilot.html'));
});
test('only a verified public page unlocks Telegram, restores after a new site release, does not duplicate',async t=>{
  const {a,save,dir,run,web,resetWebsite}=fixture(t);
  save();assert.equal((await run(async()=>{throw Error('offline');})).problems.length,1);
  assert.ok(!fs.existsSync(dir+'/site-1.json'));
  for(let i=0;i<3;i++){
    if(i===2)resetWebsite();
    assert.deepEqual(await run(),{count:1,problems:[]});
    const receipt=JSON.parse(fs.readFileSync(dir+'/site-1.json'));
    assert.equal(receipt.hash,sha(fs.readFileSync(dir+'/article.json')));
    const html=fs.readFileSync(web+'/articles/pilot.html','utf8');
    assert.match(html,/&lt;начало&gt;[\s\S]*<figure>[\s\S]*<img [\s\S]*Конец/);
    const feed=fs.readFileSync(web+'/articles/rss.xml','utf8');
    assert.equal(feed.match(/<item>/g).length,2);
    assert.match(feed,/&lt;img .*photo-.*png/);
    assert.ok(fs.readFileSync(web+'/articles.html','utf8').includes('existing content'));
    assert.equal(JSON.parse(fs.readFileSync(web+'/articles/releases.json')).articles[0].telegram,false);
  }
  a.revision++;a.title='Изменённая версия';save('changes');await run();
  assert.ok(!fs.existsSync(dir+'/site-2.json'));
  assert.ok(!fs.readFileSync(web+'/articles/pilot.html','utf8').includes(a.title));
  save();await run();assert.ok(fs.existsSync(dir+'/site-2.json'));
  assert.equal(fs.readFileSync(web+'/articles/rss.xml','utf8').match(/<item>/g).length,2);
});

