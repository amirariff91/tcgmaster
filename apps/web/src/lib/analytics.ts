/**
 * Zero-dependency GTM dataLayer analytics helper (replaces 27.5 MB posthog-js).
 * Events flow natively through GTM-PCC2JHCX into GA4 and Clarity.
 */

declare global {
  interface Window {
    dataLayer?: Array<Record<string, unknown>>;
  }
}

export function pushEvent(event: string, payload: Record<string, unknown> = {}): void {
  if (typeof window === 'undefined') return;
  window.dataLayer = window.dataLayer || [];
  window.dataLayer.push({ event, ...payload });
}

export const trackCardClicked = (card: { id?: string; name: string; game?: string; set?: string }) =>
  pushEvent('card_clicked', card);

export const trackCurrencyChanged = (currency: string) =>
  pushEvent('currency_changed', { currency });

export const trackSetViewed = (setSlug: string, gameSlug: string) =>
  pushEvent('set_viewed', { set_slug: setSlug, game_slug: gameSlug });

export const trackSearchPerformed = (query: string, resultCount?: number) =>
  pushEvent('search_performed', { query, result_count: resultCount });

export const trackInfiniteScroll = (page: number, context?: string) =>
  pushEvent('infinite_scroll', { page, context });

export const trackQuickAddUsed = (cardId: string, collectionId?: string) =>
  pushEvent('quick_add_used', { card_id: cardId, collection_id: collectionId });

export const trackContactFormSubmitted = () =>
  pushEvent('contact_form_submitted');

export const trackSettingsChanged = (setting: string, value: unknown) =>
  pushEvent('settings_changed', { setting, value });
