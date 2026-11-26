import { formatDate, formatNumber, message, resolveText, setText } from './i18n.js';

export function ratingSummary({ score, good, fair, poor }) {
  return message('biBuilder.ratingSummary', { score: formatNumber(score, { maximumFractionDigits: 1 }), good, fair, poor });
}

export function appendRatingHistory(body, history, domains) {
  if (!history?.length) return;
  const section = document.createElement('section');
  section.className = 'bi-rating-history';
  const heading = document.createElement('h4');
  setText(heading, message('biBuilder.ratingHistory'));
  const timeline = document.createElement('ol');
  for (const rating of history) {
    const item = document.createElement('li');
    const title = document.createElement('strong');
    const domain = domains?.find(domain => domain.id === rating.domain)?.label ?? rating.domain;
    setText(title, message('biBuilder.ratingHistoryEntry', {
      date: formatDate(new Date(rating.completedAt), { dateStyle: 'medium', timeStyle: 'medium' }),
      set: rating.name,
      domain: domain || message('biBuilder.allDomains'),
    }));
    const bar = document.createElement('meter');
    bar.max = 100;
    bar.value = rating.score;
    bar.setAttribute('aria-label', resolveText(message('biBuilder.ratingHistory')));
    const summary = document.createElement('span');
    setText(summary, ratingSummary(rating));
    item.append(title, bar, summary);
    timeline.append(item);
  }
  section.append(heading, timeline);
  body.append(section);
}
