import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { escapeHtml, SITE_ORIGIN } from './lib.mjs';

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const idPattern = /^V-\d{6}-[A-Z]+-\d+$/;

function assert(ok, message) {
  if (!ok) throw new Error(message);
}

function https(value) {
  const u = new URL(value);
  assert(u.protocol === 'https:' && !u.username && !u.password, 'Invalid article URL');
  return escapeHtml(value);
}

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}

export function approvedContent(envelope, now = new Date()) {
  const { content: c, release } = envelope;
  assert(envelope.schema_version === 1 && release.status === 'approved', 'Unapproved article');
  assert(idPattern.test(c.id) && c.job_id === c.id && slugPattern.test(c.slug), 'Invalid article identity');
  assert(Number.isSafeInteger(c.revision) && c.revision > 0 && Date.parse(c.publish_at) <= +now, 'Invalid publication date or revision');
  const hash = createHash('sha256').update(canonical(c)).digest('hex');
  for (const role of ['editor', 'owner']) {
    const sign = release[role];
    assert(sign?.by && sign.evidence && Number.isFinite(Date.parse(sign.at)) && sign.content_sha256 === hash, 'Missing approval for current content');
  }
  return { content: c, hash };
}

export function factoryArticle(c) {
  const blocks = c.blocks.map(b => {
    if (b.type === 'image') {
      assert(b.alt && b.rights, 'Image credit required');
      return '<figure><img loading="lazy" src="' + https(b.url) + '" alt="' + escapeHtml(b.alt) +
        '"/><figcaption>' + escapeHtml(b.rights) + '</figcaption></figure>';
    }
    assert(['h2','h3','p'].includes(b.type) && b.text, 'Invalid article block');
    return '<' + b.type + '>' + escapeHtml(b.text) + '</' + b.type + '>';
  });
  const sources = c.sources.map(s => '<li><a href="' + https(s.url) + '">' + escapeHtml(s.title) + '</a></li>').join('');
  assert([SITE_ORIGIN+'/schedule',SITE_ORIGIN+'/campus'].includes(c.cta.url), 'Invalid CTA');
  const bodyHtml = blocks.join('\n') + '<h2>Источники</h2><ul>' + sources + '</ul><p><a href="' +
    https(c.cta.url) + '">' + escapeHtml(c.cta.label) + '</a></p>';
  const data = { slug: c.slug, title: c.title, description: c.description, category: c.category, author: c.author,
    lead: c.description, date: c.publish_at.slice(0,10), status: 'published', distribution: 'site-dzen-telegram' };
  return { data, body: '', bodyHtml, teaser: c.telegram.teaser, telegram: c.telegram.enabled, dzen: c.dzen === true };
}

export function importBundle(articles, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const bySlug = new Map();
  for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.json'))) {
    const c = JSON.parse(fs.readFileSync(path.join(dir,name),'utf8')).content;
    bySlug.set(c.slug,c.id);
  }
  for (const envelope of articles) {
    const { content: c, hash } = approvedContent(envelope);
    factoryArticle(c);
    assert(!bySlug.has(c.slug) || bySlug.get(c.slug) === c.id, 'Slug belongs to another article');
    bySlug.set(c.slug,c.id);
    const filename = path.join(dir,c.id+'.json');
    if (fs.existsSync(filename)) {
      const previous = JSON.parse(fs.readFileSync(filename,'utf8'));
      assert(previous.content.slug === c.slug, 'Published slug change requires a migration');
      if (previous.content.revision > c.revision) continue;
      if (previous.content.revision === c.revision) {
        assert(previous.hash === hash, 'Conflicting article revision');
        continue;
      }
    }
    fs.writeFileSync(filename, JSON.stringify({content:c,hash},null,2)+'\n');
  }
}
