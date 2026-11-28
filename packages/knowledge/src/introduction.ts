import { record } from './snapshot.ts';

export type KnowledgeIntroduction = {
  description: string;
  useCases: string[];
  developer: string;
  rating: number | null;
};

export function validKnowledgeRating(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100;
}

export function knowledgeIntroduction(value: unknown): KnowledgeIntroduction {
  const { description, useCases, developer, rating, ...extra } = record(value, 'knowledge introduction');
  const text = (value: unknown, limit: number): value is string => typeof value === 'string' &&
    value.length <= limit && value.isWellFormed() && !/[\u0000-\u0008\u000B-\u001F\u007F]/u.test(value);
  if (Object.keys(extra).length || !text(description, 2000) || !text(developer, 1000) ||
      !Array.isArray(useCases) || useCases.length > 20 || !useCases.every(item => text(item, 300) && item.trim() && !item.includes('\n')) ||
      rating !== null && !validKnowledgeRating(rating)) throw new Error('Invalid knowledge introduction');
  return { description: description.trim(), useCases: useCases.map(item => item.trim()), developer: developer.trim(), rating };
}
