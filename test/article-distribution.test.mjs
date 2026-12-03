import assert from 'node:assert/strict';
import test from 'node:test';
import { distribution } from '../scripts/articles/distribution.mjs';

test('only approved, due, opted-in releases are syndicated as full text', () => {
  const data = { slug: 'primer', title: 'Заголовок & <', description: 'Описание', date: '2026-12-03',
    lead: 'Введение', category: 'Новости', status: 'published', distribution: 'site-dzen-telegram' };
  const entries = [data, { ...data, status: 'review' }, { ...data, date: '2026-12-04' }, { ...data, distribution: '' }]
    .map(data => ({ data, body: 'Полное тело статьи.' }));
  const { rss, releases } = distribution(entries, new Date('2026-12-02T21:01:00Z'));
  assert.equal(releases.articles.length, 1);
  assert.match(releases.articles[0].pageSha256, /^[a-f0-9]{64}$/);
  assert.match(rss, /<content:encoded>.*Полное тело статьи/);
  assert.match(rss, /Заголовок &amp; &lt;/);
  assert.equal(rss.match(/<item>/g).length, 1);
  assert.match(rss, /<contentType>blogs_only<\/contentType>/);
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { approvedContent, factoryArticle, importBundle } from '../scripts/articles/factory.mjs';
import { renderArticlePage } from '../scripts/articles/lib.mjs';

test('approved revision renders, retries, rejects a conflict and distributes only chosen destinations', () => {
  const c = {id:'V-202612-ART-01', job_id:'V-202612-ART-01', revision:1, slug:'primer',
    title:'Заголовок', category:'Клуб', description:'Лид', author:'Редактор', publish_at:'2026-11-01T00:00:00+03:00',
    blocks:[{type:'p',text:'<Безопасный полный текст>'},{type:'image',url:'https://example.org/photo.jpg',alt:'Фотография',rights:'Клуб'}],
    sources:[{title:'Источник',url:'https://example.org/source'}], cta:{label:'Расписание',url:'https://vernatunspeakclub.com/schedule'},
    telegram:{enabled:false,teaser:'Анонс'},dzen:true};
  function envelope(content) {
    // This fixture contains strings, integers, booleans and plain ASCII keys as the Python wire schema does.
    const stringify = value => value && typeof value==='object' && !Array.isArray(value)
      ? '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+stringify(value[k])).join(',')+'}'
      : Array.isArray(value) ? '['+value.map(stringify).join(',')+']' : JSON.stringify(value);
    const sig = {by:'test',at:'2026-11-01T00:00:00Z',evidence:'local test',content_sha256:createHash('sha256').update(stringify(content)).digest('hex')};
    return {schema_version:1,content,release:{status:'approved',owner:sig,editor:sig}};
  }
  const e = envelope(c);
  assert.throws(()=>approvedContent({...e,content:{...c,title:'Изменён'}}));
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(),'articles-'));
  try {
    importBundle([e,e], temporary);
    assert.equal(fs.readdirSync(temporary).length,1);
    assert.throws(()=>importBundle([envelope({...c,title:'Конфликт'})],temporary));
    const item = factoryArticle(c);
    const html = renderArticlePage(item);
    assert.match(html, /&lt;Безопасный полный текст&gt;/);
    assert.match(html, /<figure>/);
    const feed = distribution([item], new Date('2026-12-03T12:00:00Z'));
    assert.equal(feed.releases.articles[0].pageSha256,createHash('sha256').update(html).digest('hex'));
    assert.equal(feed.releases.articles[0].telegram,false);
    assert.match(feed.rss,/<item>/);
    assert.doesNotMatch(distribution([factoryArticle({...c,dzen:false})]).rss,/<item>/);
  } finally { fs.rmSync(temporary,{recursive:true,force:true}); }
});
