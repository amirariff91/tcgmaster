import type { CookieParam } from 'puppeteer';
import type { PgQuery } from '@tcgmaster/shared';

export interface PopulationCard {
  id: string;
  name: string;
  slug: string;
  number: string;
  sets?: { name?: string | null } | null;
}

export type PopulationDatabase = PgQuery;
export type PsaCookie = CookieParam;
