// Google Slides, Docs, Sheets and Drive file links mapped to Google's own embed or preview pages.
// Shared by the workbench (iframe) and the adapter (sharing check), so both use the same address.

const id = '([A-Za-z0-9_-]{10,200})';
const account = '(?:/u/\\d{1,2})?';
const patterns = [
  { kind: 'slides', host: 'docs.google.com', path: new RegExp(`^/presentation${account}/d/e/${id}(?:/|$)`), published: true },
  { kind: 'slides', host: 'docs.google.com', path: new RegExp(`^/presentation${account}/d/${id}(?:/|$)`) },
  { kind: 'document', host: 'docs.google.com', path: new RegExp(`^/document${account}/d/e/${id}(?:/|$)`), published: true },
  { kind: 'document', host: 'docs.google.com', path: new RegExp(`^/document${account}/d/${id}(?:/|$)`) },
  { kind: 'spreadsheet', host: 'docs.google.com', path: new RegExp(`^/spreadsheets${account}/d/e/${id}(?:/|$)`), published: true },
  { kind: 'spreadsheet', host: 'docs.google.com', path: new RegExp(`^/spreadsheets${account}/d/${id}(?:/|$)`) },
  { kind: 'drive', host: 'drive.google.com', path: new RegExp(`^/file${account}/d/${id}(?:/|$)`) },
];

/**
 * The embed address of a Google Slides, Docs, Sheets or Drive file link, or undefined for any other link.
 * Only HTTPS links on docs.google.com and drive.google.com qualify; the result always points at the same host.
 */
export function googleEmbed(value) {
  let url;
  try { url = new URL(value); } catch { return; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.href.length > 2048) return;
  const host = url.hostname.toLowerCase();
  for (const pattern of patterns) {
    const match = host === pattern.host && pattern.path.exec(url.pathname);
    if (!match) continue;
    const file = match[1];
    const resourceKey = url.searchParams.get('resourcekey');
    const query = new URLSearchParams();
    let path;
    if (pattern.kind === 'slides') {
      path = pattern.published ? `/presentation/d/e/${file}/embed` : `/presentation/d/${file}/embed`;
      query.set('start', 'false');
      query.set('loop', 'false');
      const slide = /^#slide=(id\.[\w-]{1,100})$/.exec(url.hash)?.[1] ?? url.searchParams.get('slide');
      if (slide && /^id\.[\w-]{1,100}$/.test(slide)) query.set('slide', slide);
    } else if (pattern.kind === 'document') {
      path = pattern.published ? `/document/d/e/${file}/pub` : `/document/d/${file}/preview`;
      if (pattern.published) query.set('embedded', 'true');
    } else if (pattern.kind === 'spreadsheet') {
      path = pattern.published ? `/spreadsheets/d/e/${file}/pubhtml` : `/spreadsheets/d/${file}/preview`;
      if (pattern.published) {
        query.set('widget', 'true');
        query.set('headers', 'false');
      }
    } else path = `/file/d/${file}/preview`;
    if (resourceKey && /^[\w-]{1,200}$/.test(resourceKey)) query.set('resourcekey', resourceKey);
    const search = query.size ? '?' + query : '';
    return { kind: pattern.kind, id: file, published: Boolean(pattern.published), embed: `https://${host}${path}${search}`,
      open: url.href };
  }
}
