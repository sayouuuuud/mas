import type { QuoteRequestStatus } from './types'

export const QUOTE_REQUEST_TRANSITIONS: Record<
  QuoteRequestStatus,
  readonly QuoteRequestStatus[]
> = {
  new: ['assigned', 'lost', 'cancelled'],
  assigned: ['in_progress', 'lost', 'cancelled'],
  in_progress: ['awaiting_customer', 'quoted', 'lost', 'cancelled'],
  awaiting_customer: ['in_progress', 'quoted', 'lost', 'cancelled'],
  quoted: ['in_progress', 'won', 'lost', 'cancelled'],
  won: ['in_progress'],
  lost: ['in_progress'],
  cancelled: ['in_progress'],
}

const CLOSED_STATUSES = ['won', 'lost', 'cancelled']

export function requiresQuoteRequestReason(from: QuoteRequestStatus, to: QuoteRequestStatus) {
  return CLOSED_STATUSES.includes(from) || CLOSED_STATUSES.includes(to) || to === 'awaiting_customer'
}

export function hasQuotationDelivery(quotation: { status?: unknown; delivery?: unknown }) {
  return Boolean(quotation.delivery) ||
    quotation.status === 'sent' || quotation.status === 'accepted' || quotation.status === 'rejected'
}
