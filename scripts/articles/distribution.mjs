import { createHash } from 'node:crypto';
import { escapeHtml, renderBody, renderArticlePage, SITE_ORIGIN } from './lib.mjs';

// Opt-in keeps the existing website archive out of the new distribution queues.
export function distribution(articles, at = new Date()) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' }).format(at);
  const approved = articles.filter(({ data }) =>
    data.status === 'published' && data.distribution === 'site-dzen-telegram' && data.date <= today);
  const items = approved.map(article => {
    const { data, body } = article;
    const url = SITE_ORIGIN + '/articles/' + data.slug;
    const text = '<p>' + escapeHtml(data.lead) + '</p>' + (article.bodyHtml ?? renderBody(body));
    return {
      slug: data.slug, url, title: data.title, teaser: article.teaser ?? data.description, telegram: article.telegram !== false, dzen: article.dzen !== false,
      pageSha256: createHash('sha256').update(renderArticlePage(article)).digest('hex'),
      rss: '<item><guid isPermaLink="true">' + escapeHtml(url) + '</guid><link>' + escapeHtml(url) +
        '</link><contentType>blogs_only</contentType><title>' + escapeHtml(data.title) + '</title><pubDate>' +
        new Date(data.date + 'T00:00:00+03:00').toUTCString() + '</pubDate><category>' +
        escapeHtml(data.category) + '</category><description>' + escapeHtml(data.description) +
        '</description><content:encoded>' + escapeHtml(text) + '</content:encoded></item>'
    };
  });
  return {
    releases: { version: 1, articles: items.map(({ rss, dzen, ...item }) => item) },
    rss: '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>' +
      '<title>Статьи Вернатуна</title><link>' + SITE_ORIGIN + '/articles</link>' +
      '<description>Армянский язык, культура и жизнь клуба</description><language>ru</language>' +
      items.filter(item => item.dzen).map(item => item.rss).join('\n') + '</channel></rss>\n'
  };
}
