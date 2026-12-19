'use client'
import { RemoteSelect } from './entity-tools'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, useEffect, type FormEvent } from 'react'
import {
  ArrowRightLeft,
  CheckCircle2,
  Download,
  Loader2,
  Plus,
  Settings2,
  Trash2,
} from 'lucide-react'
import {
  Badge,
  EmptyState,
  ErrorState,
  Field,
  LoadingState,
  RequestStatusBadge,
  REQUEST_STATUS_LABELS,
  useCopy,
} from '@/components/demo/ui'
import { useLanguage } from '@/components/language-provider'
import { Pagination } from './frontend-tools'
import {
  api,
  BackendError,
  buildApiPath,
  downloadServerExport,
  formatApiError,
} from '@/lib/api-client'
import { invalidateLiveQueries, useLiveQuery } from '@/lib/live-query'
import {
  QUOTE_REQUEST_TRANSITIONS,
  hasQuotationDelivery,
  requiresQuoteRequestReason,
} from '@/lib/quote-request-workflow'
import type {
  AdminInquiry,
  AdminQuoteRequest,
  AdminTeamMember,
  CompanySettingsRecord,
  ContentBlockRecord,
  QuoteRequestStatus,
  QuotationRecord,
  ReportsSummary,
  SalesEvent,
  UnitRecord,
} from '@/lib/types'

import { PDF_STATUS_LABELS, QUOTATION_STATUS_LABELS } from './workspace-ui'

const RFQ_STATUSES = [
  'new',
  'assigned',
  'in_progress',
  'awaiting_customer',
  'quoted',
  'won',
  'lost',
  'cancelled',
] as const

type Copy = ReturnType<typeof useCopy>
type RequestAction = 'assignment' | 'transition' | 'priority' | 'follow-up' | 'note'
type RequestFeedback = { action: RequestAction; message: string; error?: boolean }

const PRIORITY_OPTIONS = {
  low: ['منخفضة', 'Low', 'neutral'],
  normal: ['عادية', 'Normal', 'muted'],
  high: ['مرتفعة', 'High', 'gold'],
  urgent: ['عاجلة', 'Urgent', 'red'],
} as const

type RequestPriority = keyof typeof PRIORITY_OPTIONS

const REQUEST_EVENT_LABELS: Record<string, [string, string]> = {
  received: ['تم استلام الطلب', 'Request received'],
  converted: ['تم تحويل الاستفسار إلى طلب عرض سعر', 'Converted from an inquiry'],
  assign: ['تم تحديث التعيين', 'Assignment updated'],
  transition: ['تم تغيير الحالة', 'Status changed'],
  update_follow_up: ['تم تحديث بيانات إدارة الطلب', 'Request settings updated'],
  note: ['تمت إضافة ملاحظة داخلية', 'Internal note added'],
}

const CONTACT_CHANNEL_LABELS: Record<string, [string, string]> = {
  whatsapp: ['واتساب', 'WhatsApp'],
  phone: ['الهاتف', 'Phone'],
  email: ['البريد الإلكتروني', 'Email'],
}

function requestStatusLabel(status: string, c: Copy) {
  return Object.hasOwn(REQUEST_STATUS_LABELS, status)
    ? c(...REQUEST_STATUS_LABELS[status])
    : c('حالة غير معروفة', 'Unknown status')
}

function requestEventLabel(event: SalesEvent, c: Copy) {
  if (event.kind === 'assign' && event.detail?.assignedTo === null)
    return c('تم إلغاء تعيين المسؤول', 'Assignee removed')
  return Object.hasOwn(REQUEST_EVENT_LABELS, event.kind)
    ? c(...REQUEST_EVENT_LABELS[event.kind])
    : c('تم تسجيل حدث للطلب', 'Request activity recorded')
}

function requestActionError(error: unknown, lang: 'ar' | 'en', c: Copy) {
  if (error instanceof BackendError && error.status === 422) {
    switch (error.code) {
      case 'RFQ_INVALID_TRANSITION':
        return c('الانتقال ده مش متاح من حالة الطلب الحالية.', 'This transition is unavailable from the current status.')
      case 'RFQ_REASON_REQUIRED':
        return c('اكتب سبب الانتقال أو مرجع الموافقة (٣ أحرف على الأقل).', 'Enter a reason or approval reference (at least 3 characters).')
      case 'RFQ_ASSIGNEE_REQUIRED':
        return c('عيّن مسؤولًا للطلب أولًا.', 'Assign an admin to this request first.')
      case 'RFQ_DELIVERY_REQUIRED':
        return c('سجّل إرسال عرض سعر صادر لهذا الطلب أولًا.', 'Record delivery of an issued quotation for this request first.')
      default:
        return c('تعذر حفظ التغيير. راجع البيانات ومتطلبات الإجراء وحاول مرة تانية.', 'Unable to save this change. Check the fields and action requirements, then try again.')
    }
  }
  return formatApiError(error, lang)
}

function RequestActionFeedback({ action, feedback }: { action: RequestAction; feedback: RequestFeedback | null }) {
  if (feedback?.action !== action) return null
  return (
    <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'text-sm text-red-700' : 'text-sm text-primary'}>
      {feedback.message}
    </p>
  )
}

const INQUIRY_STATUSES = [
  'new',
  'assigned',
  'in_progress',
  'resolved',
  'spam',
] as const

const INQUIRY_TRANSITIONS: Record<string, string[]> = {
  new: ['assigned', 'spam'],
  assigned: ['in_progress', 'spam'],
  in_progress: ['resolved', 'spam'],
  resolved: ['in_progress'],
  spam: ['in_progress'],
}

const INQUIRY_STATUS_LABELS: Record<
  string,
  { ar: string; en: string; tone: 'gold' | 'green' | 'blue' | 'muted' | 'red' }
> = {
  new: { ar: 'جديد', en: 'New', tone: 'gold' },
  assigned: { ar: 'معيّن', en: 'Assigned', tone: 'blue' },
  in_progress: { ar: 'قيد المتابعة', en: 'In progress', tone: 'blue' },
  resolved: { ar: 'تمت المعالجة', en: 'Resolved', tone: 'green' },
  spam: { ar: 'غير مرغوب', en: 'Spam', tone: 'red' },
}

function toDatetimeLocalValue(value?: string | Date | null) {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function Dashboard() {
  const c = useCopy()

  const reportsQuery = useLiveQuery('/admin/reports', async () => {
    return (await api<ReportsSummary>('/admin/reports')).data
  })

  const publishedProductsQuery = useLiveQuery(
    '/admin/products?page=1&pageSize=1&status=published',
    async () => {
      const res = await api<unknown[]>(
        '/admin/products?page=1&pageSize=1&status=published',
      )
      return res.meta?.total ?? res.data.length
    },
  )

  const settingsQuery = useLiveQuery(
    '/admin/settings?page=1&pageSize=1',
    async () =>
      (await api<CompanySettingsRecord[]>('/admin/settings?page=1&pageSize=1'))
        .data,
  )

  const unitsQuery = useLiveQuery(
    '/admin/units?page=1&pageSize=48',
    async () =>
      (await api<UnitRecord[]>('/admin/units?page=1&pageSize=48')).data,
  )

  const contentQuery = useLiveQuery(
    '/admin/content?page=1&pageSize=48',
    async () =>
      (await api<ContentBlockRecord[]>('/admin/content?page=1&pageSize=48'))
        .data,
  )

  const summary = reportsQuery.data
  const newRequests = Number(summary?.byStatus?.new || 0)
  const inProgressRequests =
    Number(summary?.byStatus?.assigned || 0) +
    Number(summary?.byStatus?.in_progress || 0) +
    Number(summary?.byStatus?.awaiting_customer || 0)

  const hasSettings = Boolean(settingsQuery.data?.length)
  const hasActiveUnit = Boolean(unitsQuery.data?.some((u) => u.active))
  const privacyPolicy = contentQuery.data?.find(
    (block) => block.key === 'privacy',
  )
  const hasPublishedPrivacy =
    privacyPolicy?.status === 'published' && Boolean(privacyPolicy.policyVersion)
  const needsBootstrap =
    !settingsQuery.isLoading &&
    !unitsQuery.isLoading &&
    !contentQuery.isLoading &&
    (!hasSettings || !hasActiveUnit || !hasPublishedPrivacy)

  return (
    <>
      <div className="admin-heading">
        <div>
          <h1>{c('لوحة التحكم', 'Dashboard')}</h1>
          <p>
            {c(
              'نظرة تشغيلية مباشرة على الكتالوج وطلبات عروض الأسعار والاستفسارات.',
              'Live operational snapshot across catalog, quote requests and inquiries.',
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/admin/products/new" className="btn-primary">
            <Plus className="size-4" />
            {c('منتج جديد', 'New product')}
          </Link>
          <Link href="/admin/quote-requests" className="btn-outline">
            {c('جميع الطلبات', 'All requests')}
          </Link>
        </div>
      </div>

      {needsBootstrap && (
        <section className="panel mb-6 border-accent/40 bg-card">
          <h2 className="text-lg font-bold">
            {c(
              'قائمة تهيئة الجاهزية التشغيلية للموقع العام',
              'Public Readiness Setup Checklist',
            )}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {c(
              'أكمل هذه المتطلبات الأساسية لتفعيل استقبال النماذج العامة واكتمال فحص الجاهزية (/api/v1/health).',
              'Complete these core items so public forms and /api/v1/health report READY.',
            )}
          </p>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <Link
              href="/admin/settings"
              className="flex items-center justify-between rounded-xl border p-3.5 text-sm hover:border-primary"
            >
              <span>{c('1. إعدادات الشركة', '1. Company settings')}</span>
              <Badge tone={hasSettings ? 'green' : 'gold'}>
                {hasSettings ? c('مكتمل', 'Ready') : c('مطلوب', 'Pending')}
              </Badge>
            </Link>
            <Link
              href="/admin/units/new"
              className="flex items-center justify-between rounded-xl border p-3.5 text-sm hover:border-primary"
            >
              <span>{c('2. وحدة بيع نشطة', '2. Active selling unit')}</span>
              <Badge tone={hasActiveUnit ? 'green' : 'gold'}>
                {hasActiveUnit ? c('مكتمل', 'Ready') : c('مطلوب', 'Pending')}
              </Badge>
            </Link>
            <Link
              href={
                privacyPolicy ? `/admin/content/${privacyPolicy.id}` : '/admin/content/new'
              }
              className="flex items-center justify-between rounded-xl border p-3.5 text-sm hover:border-primary"
            >
              <span>
                {c(
                  '3. سياسة خصوصية منشورة (privacy)',
                  '3. Published privacy policy',
                )}
              </span>
              <Badge tone={hasPublishedPrivacy ? 'green' : 'gold'}>
                {hasPublishedPrivacy
                  ? c('مكتمل', 'Ready')
                  : c('مطلوب', 'Pending')}
              </Badge>
            </Link>
          </div>
        </section>
      )}

      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        {[
          [
            c('طلبات جديدة', 'New requests'),
            reportsQuery.isLoading ? '…' : newRequests,
            c('تنتظر التعيين والمراجعة', 'Awaiting triage'),
          ],
          [
            c('طلبات قيد المتابعة', 'Active pipeline'),
            reportsQuery.isLoading ? '…' : inProgressRequests,
            c('معيّنة أو قيد التسعير', 'Assigned or in progress'),
          ],
          [
            c('منتجات منشورة', 'Published products'),
            publishedProductsQuery.isLoading
              ? '…'
              : (publishedProductsQuery.data ?? 0),
            c('متاحة في الكتالوج العام', 'Visible in public catalog'),
          ],
          [
            c('الاستفسارات', 'Inquiries'),
            reportsQuery.isLoading ? '…' : (summary?.inquiries ?? 0),
            c('رسائل العملاء', 'Customer messages'),
          ],
          [
            c('عروض الأسعار', 'Quotations'),
            reportsQuery.isLoading ? '…' : (summary?.quotations ?? 0),
            c('كل عروض الأسعار', 'All quotations'),
          ],
        ].map(([label, val, note]) => (
          <div className="panel bg-card" key={String(label)}>
            <span className="text-sm text-muted-foreground">{label}</span>
            <strong className="my-3 block text-4xl font-bold">{val}</strong>
            <small className="text-xs text-muted-foreground">{note}</small>
          </div>
        ))}
      </div>

      <section className="panel mt-6 bg-card">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-bold">
            {c('أحدث طلبات عروض الأسعار', 'Recent quote requests')}
          </h2>
          <Link
            href="/admin/quote-requests"
            className="text-sm font-semibold text-primary"
          >
            {c('فتح صندوق الطلبات', 'Open inbox')}
          </Link>
        </div>
        <RequestTable compact />
      </section>
    </>
  )
}

export function RequestTable({ compact = false }: { compact?: boolean }) {
  const c = useCopy()
  const { lang } = useLanguage()
  const [status, setStatus] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState('')
  const pageSize = compact ? 5 : 10

  const listPath = buildApiPath('/admin/quote-requests', {
    page: compact ? 1 : page,
    pageSize,
    status: status || undefined,
    q: q.trim() || undefined,
  })

  const listQuery = useLiveQuery(listPath, async () => {
    const res = await api<AdminQuoteRequest[]>(listPath)
    return {
      data: res.data,
      meta: res.meta || {
        page: 1,
        pageSize,
        total: res.data.length,
        totalPages: 1,
      },
    }
  })

  const teamQuery = useLiveQuery('/admin/team?page=1&pageSize=48', async () => {
    return (await api<AdminTeamMember[]>('/admin/team?page=1&pageSize=48')).data
  })

  const teamMap = new Map(
    (teamQuery.data || []).map((m) => [m.id, m.displayName]),
  )
  const rows = listQuery.data?.data || []
  const meta = listQuery.data?.meta || {
    page: 1,
    pageSize,
    total: 0,
    totalPages: 1,
  }

  async function handleExport() {
    if (exporting) return
    setExporting(true)
    setExportError('')
    try {
      await downloadServerExport('quote_requests', {
        status: status || undefined,
        q: q.trim() || undefined,
      })
      invalidateLiveQueries('/admin/audit-log')
    } catch (err) {
      setExportError(formatApiError(err, lang))
    } finally {
      setExporting(false)
    }
  }

  return (
    <>
      {!compact && (
        <div className="mb-5 grid gap-3 md:grid-cols-[1fr_220px_auto]">
          <input
            className="control"
            value={q}
            onChange={(e) => {
              setQ(e.target.value)
              setPage(1)
            }}
            aria-label={c('بحث', 'Search')}
            placeholder={c(
              'بحث بالرقم المرجعي أو الشركة أو الهاتف…',
              'Search reference, company or phone…',
            )}
          />
          <select
            className="control"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value)
              setPage(1)
            }}
            aria-label={c('تصفية بالحالة', 'Filter status')}
          >
            <option value="">{c('كل الحالات', 'All statuses')}</option>
            {RFQ_STATUSES.map((s) => (
              <option key={s} value={s}>
                {c(...REQUEST_STATUS_LABELS[s])}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn-outline"
            disabled={exporting}
            onClick={() => void handleExport()}
          >
            {exporting ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Download className="size-4" />
            )}
            CSV
          </button>
        </div>
      )}

      {exportError && (
        <p role="alert" className="mb-4 text-sm text-red-700">
          {exportError}
        </p>
      )}

      {listQuery.isLoading ? (
        <LoadingState />
      ) : listQuery.error ? (
        <ErrorState
          error={listQuery.error}
          onRetry={() => void listQuery.refresh()}
        />
      ) : rows.length === 0 ? (
        <EmptyState
          title={q.trim() || status ? c('لا توجد طلبات مطابقة', 'No matching requests') : c('لا توجد طلبات عروض أسعار', 'No quote requests yet')}
          description={q.trim() || status ? c('غيّر البحث أو حالة الطلب.', 'Change the search or request status.') : c(
            'ستظهر الطلبات المرسلة من الموقع العام أو المحولة من الاستفسارات هنا فورًا.',
            'Requests submitted from the public website or converted from inquiries appear here.',
          )}
        />
      ) : (
        <div className="table-wrap">
          <table className="data-table admin-responsive-table" role="table">
            <thead role="rowgroup">
              <tr role="row">
                <th role="columnheader">{c('المرجع', 'Reference')}</th>
                <th role="columnheader">{c('العميل / الشركة', 'Customer / Company')}</th>
                <th role="columnheader">{c('الحالة', 'Status')}</th>
                <th role="columnheader">{c('المسؤول', 'Assignee')}</th>
                <th role="columnheader">{c('البنود', 'Items')}</th>
                <th role="columnheader">{c('التاريخ', 'Date')}</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {rows.map((r) => (
                <tr role="row" key={r.id}>
                  <td role="cell" data-label={c('المرجع', 'Reference')}>
                    <Link
                      href={`/admin/quote-requests/${r.id}`}
                      dir="ltr"
                      className="font-mono font-semibold text-primary hover:underline"
                    >
                      {r.reference}
                    </Link>
                  </td>
                  <td role="cell" data-label={c('العميل / الشركة', 'Customer / Company')}>
                    <strong>
                      {r.customerSnapshot?.company || r.customerSnapshot?.name}
                    </strong>
                    <small className="block text-xs text-muted-foreground">
                      {r.customerSnapshot?.name} ·{' '}
                      <span dir="ltr">{r.customerSnapshot?.phone}</span>
                    </small>
                  </td>
                  <td role="cell" data-label={c('الحالة', 'Status')}>
                    <RequestStatusBadge status={r.status} />
                  </td>
                  <td role="cell" data-label={c('المسؤول', 'Assignee')} className="text-muted-foreground">
                    {(r.assignedTo && teamMap.get(r.assignedTo)) ||
                      c('غير معيّن', 'Unassigned')}
                  </td>
                  <td role="cell" data-label={c('البنود', 'Items')}>{r.itemCount ?? r.items?.length ?? 0}</td>
                  <td role="cell" data-label={c('التاريخ', 'Date')} className="text-xs text-muted-foreground">
                    {new Date(r.createdAt).toLocaleDateString(
                      lang === 'ar' ? 'ar-EG' : 'en-EG',
                      { timeZone: 'Africa/Cairo' },
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!compact && meta.total > 0 && (
        <Pagination
          page={meta.page}
          pages={Math.max(1, meta.totalPages)}
          total={meta.total}
          onChange={setPage}
        />
      )}
    </>
  )
}

export function RequestsPage({ id }: { id?: string }) {
  const c = useCopy()
  const { lang } = useLanguage()

  const detailPath = id ? `/admin/quote-requests/${id}` : null
  const detailQuery = useLiveQuery(detailPath, async () => {
    if (!detailPath) throw new Error('Missing ID')
    return (await api<AdminQuoteRequest>(detailPath)).data
  })

  const quotationsQuery = useLiveQuery(
    id ? `/admin/quotations?requestId=${id}&pageSize=48` : null,
    async () => {
      const path = `/admin/quotations?requestId=${id}&pageSize=48`
      const first = await api<QuotationRecord[]>(path)
      const quotations = [...first.data]
      for (let page = 2; page <= (first.meta?.totalPages ?? 1); page++) {
        const result = await api<QuotationRecord[]>(`${path}&page=${page}`)
        quotations.push(...result.data)
      }
      return quotations
    },
  )

  const teamQuery = useLiveQuery(
    id ? '/admin/team?page=1&pageSize=48' : null,
    async () =>
      (await api<AdminTeamMember[]>('/admin/team?page=1&pageSize=48')).data,
  )

  const [priority, setPriority] = useState<RequestPriority>('normal')
  const [followUpDate, setFollowUpDate] = useState('')
  const [followUpTime, setFollowUpTime] = useState('')
  const [followUpError, setFollowUpError] = useState('')
  const [contactId, setContactId] = useState('')
  const [assigneeId, setAssigneeId] = useState('')
  const [nextStatus, setNextStatus] = useState<QuoteRequestStatus | ''>('')
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [pendingAction, setPendingAction] = useState<RequestAction | null>(null)
  const [feedback, setFeedback] = useState<RequestFeedback | null>(null)
  const busy = pendingAction !== null

  const request = detailQuery.data

  useEffect(() => {
    setPriority(request?.priority || 'normal')
  }, [id, request?.priority])

  useEffect(() => {
    const [date = '', time = ''] = toDatetimeLocalValue(
      request?.followUpAt,
    ).split('T')
    setFollowUpDate(date)
    setFollowUpTime(time)
    setFollowUpError('')
  }, [id, request?.followUpAt])

  useEffect(() => setContactId(request?.contactId || ''), [id, request?.contactId])
  useEffect(() => setAssigneeId(request?.assignedTo || ''), [id, request?.assignedTo])

  useEffect(() => {
    setNextStatus('')
    setReason('')
  }, [id, request?.status])

  if (!id) {
    return (
      <>
        <div className="admin-heading">
          <div>
            <h1>{c('طلبات عروض الأسعار', 'Quote requests')}</h1>
            <p>
              {c(
                'صندوق المبيعات الموحّد للمراجعة والتعيين وإعداد عروض الأسعار الرسمية.',
                'Unified sales inbox for triage, assignment and formal quotation preparation.',
              )}
            </p>
          </div>
        </div>
        <div className="panel bg-card">
          <RequestTable />
        </div>
      </>
    )
  }

  if (detailQuery.isLoading) return <LoadingState />
  if (!request) {
    return (
      <ErrorState
        error={detailQuery.error}
        onRetry={() => void detailQuery.refresh()}
        title={c('تعذر تحميل طلب عرض السعر', 'Unable to load quote request')}
      />
    )
  }

  const linkedQuotations = quotationsQuery.data || []
  const allowedTransitions = QUOTE_REQUEST_TRANSITIONS[request.status] || []
  const needsReason = nextStatus !== '' && requiresQuoteRequestReason(request.status, nextStatus)
  const awaitingAssignee = nextStatus === 'assigned' && !request.assignedTo
  const awaitingDelivery = nextStatus === 'quoted' && !linkedQuotations.some(hasQuotationDelivery)
  const canTransition = !busy && nextStatus !== '' && allowedTransitions.includes(nextStatus) &&
    !awaitingAssignee && !awaitingDelivery && (!needsReason || reason.trim().length >= 3)

  async function refreshAfterMutation() {
    invalidateLiveQueries('/admin/quote-requests')
    invalidateLiveQueries('/admin/reports')
    invalidateLiveQueries('/admin/audit-log')
    await detailQuery.refresh()
  }

  async function performRequestAction(
    action: RequestAction,
    path: string,
    method: 'PATCH' | 'POST',
    body: Record<string, unknown>,
    message: string,
  ) {
    if (busy || !request) return
    setPendingAction(action)
    setFeedback(null)
    try {
      await api(`/admin/quote-requests/${request.id}${path}`, {
        method,
        body: { ...body, version: request.version },
      })
      if (action === 'transition') {
        setNextStatus('')
        setReason('')
      }
      if (action === 'note') setNote('')
      setFeedback({ action, message })
      await refreshAfterMutation().catch(() => {
        setFeedback({
          action,
          message: c('تم الحفظ، لكن تعذر تحديث بيانات الطلب. حدّث الصفحة لعرض آخر تغيير.', 'Saved, but the request could not be refreshed. Reload to see the latest change.'),
          error: true,
        })
      })
    } catch (err) {
      setFeedback({ action, message: requestActionError(err, lang, c), error: true })
      if (err instanceof BackendError && err.status === 409)
        await detailQuery.refresh().catch(() => undefined)
    } finally {
      setPendingAction(null)
    }
  }

  async function saveMetadata(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy || !request) return
    setFeedback(null)
    setFollowUpError('')

    let followUpIso: string | null = null
    const clock = followUpTime
      .trim()
      .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
      .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))

    if (followUpDate || clock) {
      const time = /^([01]?[0-9]|2[0-3]):?([0-5][0-9])$/.exec(clock)
      if (!followUpDate || !time) {
        setFollowUpError(
          c(
            'اختار تاريخ واكتب وقت صحيح بنظام 24 ساعة، مثل 14:30 أو 1430.',
            'Choose a date and enter a valid 24-hour time, such as 14:30 or 1430.',
          ),
        )
        return
      }

      const local = `${followUpDate}T${time[1].padStart(2, '0')}:${time[2]}`
      const date = new Date(local)
      if (toDatetimeLocalValue(date) !== local) {
        setFollowUpError(
          c(
            'الموعد ده غير متاح في توقيت جهازك. اختار وقت تاني.',
            'This date and time is unavailable in your device time zone. Choose another time.',
          ),
        )
        return
      }

      followUpIso =
        request.followUpAt && toDatetimeLocalValue(request.followUpAt) === local
          ? request.followUpAt
          : date.toISOString()
    }

    await performRequestAction('follow-up', '', 'PATCH', {
      followUpAt: followUpIso,
      contactId: contactId || null,
    }, c('تم حفظ المتابعة والربط.', 'Follow-up and contact link saved.'))
  }

  async function saveAssignment() {
    await performRequestAction('assignment', '/assign', 'POST', {
      assignedTo: assigneeId || null,
    }, c('تم تحديث مسؤول الطلب.', 'Assignee updated.'))
  }

  async function runTransition(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!canTransition) return
    await performRequestAction('transition', '/transitions', 'POST', {
      status: nextStatus,
      reason: reason.trim(),
    }, c('تم تحديث حالة الطلب وتسجيل الحدث.', 'Status updated and logged.'))
  }

  async function addNote(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (note.trim().length < 2) return
    await performRequestAction('note', '/events', 'POST', {
      body: note.trim(),
    }, c('تمت إضافة الملاحظة الداخلية.', 'Internal note recorded.'))
  }

  return (
    <>
      <div className="admin-heading">
        <div>
          <Link href="/admin/quote-requests" className="text-sm text-primary">
            {c('العودة للطلبات', 'Back to requests')}
          </Link>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <h1 dir="ltr" className="font-mono">
              {request.reference}
            </h1>
            <RequestStatusBadge status={request.status} />
            <span className="font-mono text-xs text-muted-foreground">
              v{request.version}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href={`/admin/quotations/new?requestId=${request.id}`}
            className="btn-primary"
          >
            <Plus className="size-4" />
            {c('إعداد مسودة عرض سعر', 'Prepare quotation draft')}
          </Link>
        </div>
      </div>

      <section className="panel mb-6 bg-card" aria-labelledby="request-workflow-title">
        <h2 id="request-workflow-title" className="mb-5 text-xl font-bold">
          {c('إدارة الطلب', 'Manage request')}
        </h2>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <form className="min-w-0 space-y-4 rounded-xl border bg-muted/30 p-4 sm:p-5" onSubmit={runTransition}>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-semibold">{c('تغيير حالة الطلب', 'Change request status')}</h3>
              <span className="text-sm text-muted-foreground">{c('الحالة الحالية', 'Current status')}</span>
              <RequestStatusBadge status={request.status} />
            </div>
            <Field label={c('الحالة التالية', 'Next status')}>
              <select
                className="control"
                value={nextStatus}
                disabled={busy || allowedTransitions.length === 0}
                onChange={(e) => {
                  setNextStatus(e.target.value as QuoteRequestStatus | '')
                  setReason('')
                  setFeedback(null)
                }}
              >
                <option value="">{c('اختر الحالة التالية', 'Choose the next status')}</option>
                {allowedTransitions.map((status) => (
                  <option key={status} value={status}>
                    {requestStatusLabel(status, c)}
                  </option>
                ))}
              </select>
            </Field>
            {awaitingAssignee && (
              <p className="text-sm text-muted-foreground">
                {c('اختار مسؤول متابعة واحفظ التعيين عشان ينتقل الطلب إلى «معيّن».', 'Choose a case owner and save the assignment to mark the request as assigned.')}
              </p>
            )}
            {awaitingDelivery && (
              <p className="text-sm text-muted-foreground">
                {quotationsQuery.isLoading
                  ? c('جاري التحقق من عروض الأسعار المرتبطة…', 'Checking linked quotations…')
                  : quotationsQuery.error
                    ? c('تعذر التحقق من إرسال عرض السعر.', 'Unable to verify quotation delivery.')
                    : c('أصدر عرض سعر للطلب وسجّل إرساله للعميل أولًا.', 'Issue a quotation for this request and record its delivery first.')}{' '}
                <a href="#linked-request-quotations" className="text-primary underline">
                  {c('عروض الأسعار المرتبطة', 'Linked quotations')}
                </a>
              </p>
            )}
            {nextStatus && !awaitingAssignee && !awaitingDelivery && (
              <Field
                label={needsReason ? c('سبب الانتقال (إلزامي)', 'Reason (required)') : c('سبب الانتقال (اختياري)', 'Reason (optional)')}
                hint={needsReason ? c('اكتب ٣ أحرف على الأقل. السبب هيتسجل في السجل الزمني.', 'Enter at least 3 characters. The reason appears in the timeline.') : undefined}
              >
                <input
                  className="control"
                  required={needsReason}
                  minLength={needsReason ? 3 : undefined}
                  maxLength={1000}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </Field>
            )}
            <RequestActionFeedback action="transition" feedback={feedback} />
            <button
              type="submit"
              className="btn-primary w-full sm:w-auto"
              disabled={!canTransition}
            >
              {pendingAction === 'transition' && <Loader2 className="size-4 animate-spin" />}
              {c('تأكيد تغيير الحالة', 'Confirm status change')}
            </button>
          </form>

          <div className="min-w-0 space-y-5">
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault()
                void performRequestAction('priority', '', 'PATCH', { priority }, c('تم حفظ الأولوية.', 'Priority saved.'))
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold">{c('أولوية الطلب', 'Request priority')}</h3>
                <Badge tone={PRIORITY_OPTIONS[request.priority || 'normal'][2]}>
                  {c(PRIORITY_OPTIONS[request.priority || 'normal'][0], PRIORITY_OPTIONS[request.priority || 'normal'][1])}
                </Badge>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-36 flex-1">
                  <Field label={c('تغيير الأولوية', 'Change priority')}>
                    <select className="control" value={priority} onChange={(e) => setPriority(e.target.value as RequestPriority)}>
                      {Object.entries(PRIORITY_OPTIONS).map(([value, [ar, en]]) => (
                        <option key={value} value={value}>{c(ar, en)}</option>
                      ))}
                    </select>
                  </Field>
                </div>
                <button type="submit" className="btn-outline" disabled={busy || priority === (request.priority || 'normal')}>
                  {c('حفظ الأولوية', 'Save priority')}
                </button>
              </div>
              <RequestActionFeedback action="priority" feedback={feedback} />
            </form>

            <div className="space-y-3 border-t pt-4">
              <h3 className="font-semibold">{c('تعيين الطلب', 'Assign request')}</h3>
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-36 flex-1">
                  <Field label={c('مسؤول المتابعة', 'Case owner')}>
                    <select
                      className="control"
                      value={assigneeId}
                      disabled={teamQuery.isLoading || Boolean(teamQuery.error)}
                      onChange={(e) => setAssigneeId(e.target.value)}
                    >
                      <option value="">{c('غير معيّن', 'Unassigned')}</option>
                      {assigneeId && !(teamQuery.data || []).some((m) => m.active && m.id === assigneeId) && (
                        <option value={assigneeId}>{c('المسؤول الحالي', 'Current assignee')}</option>
                      )}
                      {(teamQuery.data || []).filter((m) => m.active).map((m) => (
                        <option key={m.id} value={m.id}>{m.displayName}</option>
                      ))}
                    </select>
                  </Field>
                </div>
                <button
                  type="button"
                  className="btn-outline"
                  disabled={busy || teamQuery.isLoading || Boolean(teamQuery.error) || assigneeId === (request.assignedTo || '')}
                  onClick={() => void saveAssignment()}
                >
                  {c('حفظ التعيين', 'Save assignment')}
                </button>
              </div>
              {teamQuery.error && (
                <p className="text-sm text-muted-foreground">{c('تعذر تحميل مسؤولي المتابعة.', 'Unable to load case owners.')}</p>
              )}
              <RequestActionFeedback action="assignment" feedback={feedback} />
            </div>
          </div>
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        <div className="space-y-6">
          <section className="panel bg-card">
            <h2 className="mb-4 text-xl font-bold">
              {c(
                'البنود المطلوبة (لقطة العميل المحفوظة)',
                'Requested items (immutable snapshot)',
              )}
            </h2>
            <div className="space-y-3">
              {(request.items || []).map((item) => {
                const snapName = item.snapshot?.name
                  ? lang === 'ar'
                    ? item.snapshot.name.ar
                    : item.snapshot.name.en
                  : item.snapshot?.description
                const varLabel = item.snapshot?.label
                  ? lang === 'ar'
                    ? item.snapshot.label.ar
                    : item.snapshot.label.en
                  : null
                const unitDisplay = item.snapshot?.unit
                  ? lang === 'ar'
                    ? item.snapshot.unit.ar
                    : item.snapshot.unit.en
                  : item.snapshot?.unitCode || ''

                return (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-start justify-between gap-4 rounded-xl bg-muted/60 p-4"
                  >
                    <div>
                      <strong>
                        {snapName || c('بند مخصص', 'Custom item')}
                      </strong>
                      {varLabel && (
                        <small className="mt-0.5 block text-xs text-muted-foreground">
                          {varLabel}
                          {item.snapshot?.sku
                            ? ` · SKU: ${item.snapshot.sku}`
                            : ''}
                        </small>
                      )}
                      {item.notes && (
                        <small className="mt-1 block text-xs text-muted-foreground">
                          {item.notes}
                        </small>
                      )}
                    </div>
                    <Badge tone="gold">
                      {item.quantity} {unitDisplay}
                    </Badge>
                  </div>
                )
              })}
            </div>
            {request.notes && (
              <div className="mt-5 rounded-xl border bg-muted/30 p-4">
                <strong className="block text-xs text-muted-foreground">
                  {c('ملاحظات العميل العامة', 'Customer notes')}
                </strong>
                <p className="mt-1 text-sm leading-7">{request.notes}</p>
              </div>
            )}
          </section>

          <section id="linked-request-quotations" className="panel scroll-mt-6 bg-card">
            <div className="mb-4">
              <h2 className="text-xl font-bold">
                {c('عروض الأسعار المرتبطة', 'Linked quotations')}
              </h2>

            </div>
            {quotationsQuery.error ? (
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <p role="alert">{c('تعذر تحميل عروض الأسعار المرتبطة.', 'Unable to load linked quotations.')}</p>
                <button type="button" className="text-primary underline" onClick={() => void quotationsQuery.refresh().catch(() => undefined)}>
                  {c('حاول مرة تانية', 'Retry')}
                </button>
              </div>
            ) : quotationsQuery.isLoading ? (
              <p role="status" className="text-sm text-muted-foreground">{c('جاري تحميل عروض الأسعار…', 'Loading linked quotations…')}</p>
            ) : linkedQuotations.length ? (
              <div className="space-y-2">
                {linkedQuotations.map((q) => (
                  <Link
                    key={q.id}
                    href={`/admin/quotations/${q.id}`}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3.5 hover:border-primary"
                  >
                    <div>
                      <strong dir="ltr" className="font-mono text-primary">
                        {q.number || c('مسودة غير مصدرة', 'Draft')} · R
                        {q.revision}
                      </strong>
                      <small className="block text-xs text-muted-foreground">
                        {c(...QUOTATION_STATUS_LABELS[q.status])} · PDF: {c(...PDF_STATUS_LABELS[q.pdfStatus || 'none'])}
                        {hasQuotationDelivery(q) && ` · ${c('تم تسجيل الإرسال', 'Delivery recorded')}`}
                      </small>
                    </div>
                    <strong dir="ltr" className="font-mono text-sm">
                      {(Number(q.totals?.total || 0) / 100).toLocaleString(
                        'en-EG',
                      )}{' '}
                      {q.currency}
                    </strong>
                  </Link>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                {c(
                  'لم يتم إنشاء عرض سعر لهذا الطلب بعد.',
                  'No quotation has been created for this request yet.',
                )}
              </p>
            )}
          </section>

          <section className="panel bg-card">
            <h2 className="mb-4 text-xl font-bold">
              {c(
                'السجل الزمني والملاحظات الداخلية',
                'Timeline & internal notes',
              )}
            </h2>
            <form className="mb-6 space-y-3" onSubmit={addNote}>
              <textarea
                className="control"
                rows={3}
                maxLength={2000}
                aria-label={c('ملاحظة داخلية', 'Internal note')}
                placeholder={c(
                  'أضف ملاحظة متابعة داخلية…',
                  'Add an internal follow-up note persisted to the database…',
                )}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
              <button
                type="submit"
                className="btn-primary"
                disabled={busy || note.trim().length < 2}
              >
                {pendingAction === 'note' && <Loader2 className="size-4 animate-spin" />}
                {c('حفظ الملاحظة', 'Save note')}
              </button>
              <RequestActionFeedback action="note" feedback={feedback} />
            </form>

            <ol className="space-y-3 text-sm">
              {[...(request.events || [])].reverse().map((ev) => {
                const { body, from, to, status, reason } = ev.detail || {}
                const next = to || (ev.kind === 'transition' && typeof status === 'string' ? status : '')
                return (
                  <li
                    key={ev.id}
                    className="rounded-lg border-s-2 border-primary bg-muted/40 py-2.5 ps-4 pe-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="font-semibold text-foreground">
                        {requestEventLabel(ev, c)}
                      </span>
                      <time dateTime={ev.createdAt}>
                        {new Date(ev.createdAt).toLocaleString(
                          lang === 'ar' ? 'ar-EG' : 'en-EG',
                          { timeZone: 'Africa/Cairo' },
                      )}
                    </time>
                  </div>
                  {next && (
                    <p className="mt-1.5 text-muted-foreground">
                      {from
                        ? c(`من ${requestStatusLabel(from, c)} إلى ${requestStatusLabel(next, c)}`, `From ${requestStatusLabel(from, c)} to ${requestStatusLabel(next, c)}`)
                        : requestStatusLabel(next, c)}
                    </p>
                  )}
                  {body && <p className="mt-1.5 whitespace-pre-wrap break-words leading-7">{body}</p>}
                  {typeof reason === 'string' && reason.trim() && (
                    <p className="mt-1.5 whitespace-pre-wrap break-words leading-7">{c('السبب', 'Reason')}{' — '}{reason}</p>
                  )}
                </li>
                )
              })}
            </ol>
            {!request.events?.length && (
              <p className="text-sm text-muted-foreground">{c('لسه مفيش أحداث مسجّلة للطلب.', 'No activity recorded yet.')}</p>
            )}
          </section>
        </div>

        <aside className="space-y-6">
          <div className="panel space-y-2 bg-card text-sm">
            <h2 className="text-lg font-bold">
              {c('بيانات العميل وقت الطلب', 'Customer snapshot')}
            </h2>
            <p className="font-semibold">
              {request.customerSnapshot?.company ||
                c('بدون اسم شركة', 'No company name')}
            </p>
            <p>{request.customerSnapshot?.name}</p>
            <p dir="ltr">{request.customerSnapshot?.phone}</p>
            {request.customerSnapshot?.email && (
              <p dir="ltr">{request.customerSnapshot.email}</p>
            )}
            <p className="text-muted-foreground">
              {[
                request.customerSnapshot?.city,
                request.customerSnapshot?.governorate,
              ]
                .filter(Boolean)
                .join(' — ')}
            </p>
            <p className="pt-1 text-xs text-muted-foreground">
              {c('قناة التواصل المفضلة:', 'Preferred channel:')}{' '}
              {c(...(CONTACT_CHANNEL_LABELS[request.customerSnapshot?.preferredChannel || ''] || ['غير محددة', 'Not specified']))} ·{' '}
              {c('سياسة:', 'Policy:')} {request.privacy?.policyVersion}
            </p>
          </div>

        </aside>
      </div>

      <form className="panel mt-6 space-y-5 bg-card" onSubmit={saveMetadata}>
        <h2 className="flex items-center gap-2 text-xl font-bold">
          <Settings2 className="size-5 text-primary" aria-hidden="true" />
          {c('المتابعة وربط العميل', 'Follow-up and customer link')}
        </h2>
        <div className="grid items-start gap-6 md:grid-cols-2">
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium">
              {c('موعد المتابعة القادم', 'Next follow-up')}
            </legend>
            <div className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-3">
              <Field label={c('التاريخ', 'Date')}>
                <input
                  type="date"
                  dir="ltr"
                  className="control min-w-0"
                  value={followUpDate}
                  onChange={(e) => {
                    setFollowUpDate(e.target.value)
                    setFollowUpError('')
                  }}
                />
              </Field>
              <Field label={c('الساعة', 'Time')}>
                <input
                  type="text"
                  inputMode="numeric"
                  dir="ltr"
                  className="control min-w-0"
                  placeholder="14:30"
                  maxLength={5}
                  value={followUpTime}
                  onChange={(e) => {
                    setFollowUpTime(e.target.value)
                    setFollowUpError('')
                  }}
                />
              </Field>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs">
              <span className="text-muted-foreground">
                {c('24 ساعة بتوقيت جهازك', '24-hour time on your device')}
              </span>
              {(followUpDate || followUpTime) && (
                <button
                  type="button"
                  className="text-primary underline"
                  onClick={() => {
                    setFollowUpDate('')
                    setFollowUpTime('')
                    setFollowUpError('')
                  }}
                >
                  {c('مسح الموعد', 'Clear date and time')}
                </button>
              )}
            </div>
            {followUpError && (
              <p className="text-sm text-red-700" role="alert">
                {followUpError}
              </p>
            )}
          </fieldset>
          <Field label={c('ربط بسجل عميل', 'Linked customer contact')}>
            <RemoteSelect
              resource="customers"
              value={contactId}
              onChange={setContactId}
              label={c('اختيار عميل', 'Choose customer')}
            />
            {contactId && (
              <Link
                className="text-sm text-primary underline"
                href={`/admin/customers/${contactId}`}
              >
                {c('فتح سجل العميل وطلباته', 'Open customer history')}
              </Link>
            )}
          </Field>
        </div>
        <RequestActionFeedback action="follow-up" feedback={feedback} />
        <button type="submit" className="btn-outline w-full sm:w-auto" disabled={busy}>
          {c('حفظ المتابعة والربط', 'Save follow-up and link')}
        </button>
      </form>
    </>
  )
}

export function InquiriesWorkspace({ id }: { id?: string }) {
  const c = useCopy()
  const { lang } = useLanguage()
  const router = useRouter()

  const [q, setQ] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [page, setPage] = useState(1)
  const [exporting, setExporting] = useState(false)

  const listPath = !id
    ? buildApiPath('/admin/inquiries', {
        page,
        pageSize: 12,
        q: q.trim() || undefined,
        status: statusFilter || undefined,
      })
    : null

  const listQuery = useLiveQuery(listPath, async () => {
    if (!listPath) throw new Error('Detail mode')
    const res = await api<AdminInquiry[]>(listPath)
    return {
      data: res.data,
      meta: res.meta || {
        page: 1,
        pageSize: 12,
        total: res.data.length,
        totalPages: 1,
      },
    }
  })

  const detailPath = id ? `/admin/inquiries/${id}` : null
  const detailQuery = useLiveQuery(detailPath, async () => {
    if (!detailPath) throw new Error('List mode')
    return (await api<AdminInquiry>(detailPath)).data
  })

  const teamQuery = useLiveQuery(
    id ? '/admin/team?page=1&pageSize=48' : null,
    async () =>
      (await api<AdminTeamMember[]>('/admin/team?page=1&pageSize=48')).data,
  )

  const unitsQuery = useLiveQuery(
    id ? '/admin/units?page=1&pageSize=48' : null,
    async () =>
      (await api<UnitRecord[]>('/admin/units?page=1&pageSize=48')).data,
  )

  const inquiry = detailQuery.data
  const activeUnits = (unitsQuery.data || []).filter((u) => u.active)

  const [assigneeId, setAssigneeId] = useState('')
  const [nextStatus, setNextStatus] = useState('')
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [convertItems, setConvertItems] = useState<
    Array<{
      customName: string
      quantity: number
      unitCode: string
      notes: string
    }>
  >([])
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [errorMsg, setErrorMsg] = useState('')

  useEffect(() => {
    if (!inquiry) return
    setAssigneeId(inquiry.assignedTo || '')
    const allowed = INQUIRY_TRANSITIONS[inquiry.status] || []
    setNextStatus((prev) => (allowed.includes(prev) ? prev : allowed[0] || ''))
    if (convertItems.length === 0) {
      setConvertItems([
        {
          customName: inquiry.message || '',
          quantity: 1,
          unitCode: activeUnits[0]?.code || 'unit',
          notes: '',
        },
      ])
    }
  }, [inquiry, activeUnits.length])

  if (!id) {
    const rows = listQuery.data?.data || []
    const meta = listQuery.data?.meta || {
      page: 1,
      pageSize: 12,
      total: 0,
      totalPages: 1,
    }

    return (
      <>
        <div className="admin-heading">
          <div>
            <h1>{c('الرسائل والاستفسارات', 'Inquiries')}</h1>
            <p>
              {c(
                'إدارة رسائل نموذج التواصل وتحويل الاستفسارات المؤهلة إلى طلبات عروض أسعار.',
                'Manage contact messages and convert qualified inquiries into quote requests.',
              )}
            </p>
          </div>
          <button
            type="button"
            className="btn-outline"
            disabled={exporting}
            onClick={async () => {
              setExporting(true)
              try {
                await downloadServerExport('inquiries', {
                  q: q.trim() || undefined,
                  status: statusFilter || undefined,
                })
                invalidateLiveQueries('/admin/audit-log')
              } finally {
                setExporting(false)
              }
            }}
          >
            {exporting ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Download className="size-4" />
            )}
            CSV
          </button>
        </div>

        <div className="panel bg-card">
          <div className="mb-5 grid gap-3 md:grid-cols-[1fr_220px]">
            <input
              className="control"
              value={q}
              onChange={(e) => {
                setQ(e.target.value)
                setPage(1)
              }}
              placeholder={c(
                'بحث بالمرجع أو الموضوع أو الهاتف…',
                'Search reference, subject or phone…',
              )}
            />
            <select
              className="control"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value)
                setPage(1)
              }}
            >
              <option value="">{c('كل الحالات', 'All statuses')}</option>
              {INQUIRY_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {c(INQUIRY_STATUS_LABELS[s].ar, INQUIRY_STATUS_LABELS[s].en)}
                </option>
              ))}
            </select>
          </div>

          {listQuery.isLoading ? (
            <LoadingState />
          ) : listQuery.error ? (
            <ErrorState
              error={listQuery.error}
              onRetry={() => void listQuery.refresh()}
            />
          ) : rows.length === 0 ? (
            <EmptyState
              title={c('لا توجد استفسارات', 'No inquiries found')}
              description={c(
                'ستظهر رسائل صفحة تواصل معنا هنا تلقائيًا.',
                'Messages submitted via the Contact page appear here.',
              )}
            />
          ) : (
            <div className="table-wrap">
              <table className="data-table admin-responsive-table" role="table">
                <thead role="rowgroup">
                  <tr role="row">
                    <th role="columnheader">{c('المرجع', 'Reference')}</th>
                    <th role="columnheader">{c('المرسل', 'Sender')}</th>
                    <th role="columnheader">{c('الموضوع', 'Subject')}</th>
                    <th role="columnheader">{c('الحالة', 'Status')}</th>
                    <th role="columnheader">{c('تحويل RFQ', 'RFQ Conversion')}</th>
                    <th role="columnheader">{c('التاريخ', 'Date')}</th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {rows.map((inq) => {
                    const st =
                      INQUIRY_STATUS_LABELS[inq.status] ||
                      INQUIRY_STATUS_LABELS.new
                    return (
                      <tr role="row" key={inq.id}>
                        <td role="cell" data-label={c('المرجع', 'Reference')}>
                          <Link
                            href={`/admin/inquiries/${inq.id}`}
                            dir="ltr"
                            className="font-mono font-semibold text-primary hover:underline"
                          >
                            {inq.reference}
                          </Link>
                        </td>
                        <td role="cell" data-label={c('المرسل', 'Sender')}>
                          <strong>
                            {inq.customerSnapshot?.company ||
                              inq.customerSnapshot?.name}
                          </strong>
                          <small className="block text-xs text-muted-foreground">
                            <span dir="ltr">{inq.customerSnapshot?.phone}</span>
                          </small>
                        </td>
                        <td role="cell" data-label={c('الموضوع', 'Subject')}><p className="line-clamp-2 max-w-sm break-words">{inq.message}</p></td>
                        <td role="cell" data-label={c('الحالة', 'Status')}>
                          <Badge tone={st.tone}>{c(st.ar, st.en)}</Badge>
                        </td>
                        <td role="cell" data-label={c('تحويل RFQ', 'RFQ Conversion')}>
                          {inq.convertedRequestId ? (
                            <Link
                              href={`/admin/quote-requests/${inq.convertedRequestId}`}
                              className="text-xs font-semibold text-primary hover:underline"
                            >
                              {c('تم التحويل لطلب عرض سعر', 'Converted to RFQ')}
                            </Link>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              —
                            </span>
                          )}
                        </td>
                        <td role="cell" data-label={c('التاريخ', 'Date')} className="text-xs text-muted-foreground">
                          {new Date(inq.createdAt).toLocaleDateString(
                            lang === 'ar' ? 'ar-EG' : 'en-EG',
                            { timeZone: 'Africa/Cairo' },
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}

          {meta.total > 0 && (
            <Pagination
              page={meta.page}
              pages={Math.max(1, meta.totalPages)}
              total={meta.total}
              onChange={setPage}
            />
          )}
        </div>
      </>
    )
  }

  if (detailQuery.isLoading) return <LoadingState />
  if (detailQuery.error || !inquiry) {
    return (
      <ErrorState
        error={detailQuery.error}
        onRetry={() => void detailQuery.refresh()}
      />
    )
  }

  const statusMeta =
    INQUIRY_STATUS_LABELS[inquiry.status] || INQUIRY_STATUS_LABELS.new
  const allowedTransitions = INQUIRY_TRANSITIONS[inquiry.status] || []
  const needsReopenReason = ['resolved', 'spam'].includes(inquiry.status)

  async function convertToRfq(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy || !inquiry || inquiry.convertedRequestId) return
    const validItems = convertItems
      .map((it) => ({
        description: it.customName.trim(),
        quantity: Number(it.quantity),
        unitCode: it.unitCode,
        notes: it.notes.trim(),
      }))
      .filter(
        (it) => it.description.length >= 2 && it.quantity > 0 && it.unitCode,
      )

    if (!validItems.length) {
      setErrorMsg(
        c(
          'أضف بندًا واحدًا صالحًا على الأقل بوحدة بيع نشطة.',
          'Add at least one valid item with an active selling unit.',
        ),
      )
      return
    }

    setBusy(true)
    setErrorMsg('')
    setFeedback('')
    try {
      const res = await api<{ convertedRequestId: string; reference: string }>(
        `/admin/inquiries/${inquiry.id}/convert`,
        {
          method: 'POST',
          body: {
            version: inquiry.version,
            items: validItems,
          },
        },
      )
      invalidateLiveQueries('/admin/inquiries')
      invalidateLiveQueries('/admin/quote-requests')
      invalidateLiveQueries('/admin/reports')
      router.push(`/admin/quote-requests/${res.data.convertedRequestId}`)
    } catch (err) {
      setErrorMsg(formatApiError(err, lang))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="admin-heading">
        <div>
          <Link href="/admin/inquiries" className="text-sm text-primary">
            {c('العودة للاستفسارات', 'Back to inquiries')}
          </Link>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <h1 dir="ltr" className="font-mono">
              {inquiry.reference}
            </h1>
            <Badge tone={statusMeta.tone}>
              {c(statusMeta.ar, statusMeta.en)}
            </Badge>
          </div>
        </div>
      </div>

      {feedback && (
        <p role="status" className="mb-4 text-sm font-medium text-primary">
          {feedback}
        </p>
      )}
      {errorMsg && (
        <p role="alert" className="mb-4 text-sm font-medium text-red-700">
          {errorMsg}
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        <div className="space-y-6">
          <section className="panel bg-card">
            <h2 className="text-xl font-bold">{inquiry.message}</h2>
            <p className="mt-3 whitespace-pre-line text-sm leading-8 text-foreground/90">
              {inquiry.message}
            </p>
          </section>

          <section className="panel bg-card">
            <div className="mb-4 flex items-center gap-2">
              <ArrowRightLeft className="size-5 text-primary" />
              <h2 className="text-xl font-bold">
                {c(
                  'تحويل الاستفسار إلى طلب عرض سعر (لمرة واحدة)',
                  'Convert Inquiry to Quote Request (single-use)',
                )}
              </h2>
            </div>

            {inquiry.convertedRequestId ? (
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-emerald-200 bg-emerald-50/60 p-4">
                <div className="flex items-center gap-2 text-sm font-medium text-emerald-900">
                  <CheckCircle2 className="size-5 text-emerald-700" />
                  {c(
                    'تم تحويل هذا الاستفسار بالفعل ولا يمكن تحويله مرة أخرى.',
                    'This inquiry has already been converted and cannot be converted again.',
                  )}
                </div>
                <Link
                  href={`/admin/quote-requests/${inquiry.convertedRequestId}`}
                  className="btn-primary"
                >
                  {c('فتح طلب عرض السعر', 'Open Quote Request')}
                </Link>
              </div>
            ) : inquiry.status === 'spam' ? (
              <p className="text-sm text-muted-foreground">
                {c(
                  'لا يمكن تحويل استفسار مصنّف كغير مرغوب (Spam) إلى طلب عرض سعر.',
                  'Spam inquiries cannot be converted into quote requests.',
                )}
              </p>
            ) : !activeUnits.length ? (
              <p className="text-sm text-amber-800">
                {c(
                  'أضف وحدة بيع نشطة أولًا من قسم وحدات البيع والقياس قبل التحويل.',
                  'Create at least one active selling unit in Units before converting.',
                )}
              </p>
            ) : (
              <form className="space-y-4" onSubmit={convertToRfq}>
                {convertItems.map((it, idx) => (
                  <div
                    key={idx}
                    className="grid gap-3 rounded-xl border p-3.5 sm:grid-cols-[1fr_110px_140px_auto]"
                  >
                    <input
                      className="control"
                      required
                      placeholder={c(
                        'وصف البند المطلوب',
                        'Requested item name',
                      )}
                      value={it.customName}
                      onChange={(e) =>
                        setConvertItems((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? { ...row, customName: e.target.value }
                              : row,
                          ),
                        )
                      }
                    />
                    <input
                      type="number"
                      min={0.001}
                      step="any"
                      className="control"
                      required
                      value={it.quantity}
                      onChange={(e) =>
                        setConvertItems((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? { ...row, quantity: Number(e.target.value) }
                              : row,
                          ),
                        )
                      }
                    />
                    <select
                      className="control"
                      value={it.unitCode}
                      onChange={(e) =>
                        setConvertItems((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? { ...row, unitCode: e.target.value }
                              : row,
                          ),
                        )
                      }
                    >
                      {activeUnits.map((u) => (
                        <option key={u.id} value={u.code}>
                          {lang === 'ar' ? u.name.ar : u.name.en} ({u.code})
                        </option>
                      ))}
                    </select>
                    {convertItems.length > 1 && (
                      <button
                        type="button"
                        className="icon-button text-red-700"
                        onClick={() =>
                          setConvertItems((prev) =>
                            prev.filter((_, i) => i !== idx),
                          )
                        }
                        aria-label={c('حذف البند', 'Remove line')}
                      >
                        <Trash2 className="size-4" />
                      </button>
                    )}
                  </div>
                ))}
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="btn-outline"
                    onClick={() =>
                      setConvertItems((prev) => [
                        ...prev,
                        {
                          customName: '',
                          quantity: 1,
                          unitCode: activeUnits[0]?.code || 'unit',
                          notes: '',
                        },
                      ])
                    }
                  >
                    <Plus className="size-4" />
                    {c('إضافة بند آخر', 'Add item')}
                  </button>
                  <button type="submit" className="btn-primary" disabled={busy}>
                    {busy && <Loader2 className="size-4 animate-spin" />}
                    {c('تحويل إلى طلب عرض سعر', 'Convert to RFQ')}
                  </button>
                </div>
              </form>
            )}
          </section>

          <section className="panel bg-card">
            <h2 className="mb-4 text-xl font-bold">
              {c('الملاحظات الداخلية والسجل', 'Internal notes & timeline')}
            </h2>
            <form
              className="mb-5 space-y-3"
              onSubmit={async (e) => {
                e.preventDefault()
                if (busy || !note.trim()) return
                setBusy(true)
                setErrorMsg('')
                try {
                  await api(`/admin/inquiries/${inquiry.id}/events`, {
                    method: 'POST',
                    body: { version: inquiry.version, body: note.trim() },
                  })
                  setNote('')
                  await detailQuery.refresh()
                  setFeedback(c('تم حفظ الملاحظة.', 'Note saved.'))
                } catch (err) {
                  setErrorMsg(formatApiError(err, lang))
                } finally {
                  setBusy(false)
                }
              }}
            >
              <textarea
                className="control"
                rows={3}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={c('أضف ملاحظة متابعة…', 'Add follow-up note…')}
              />
              <button
                type="submit"
                className="btn-primary"
                disabled={busy || !note.trim()}
              >
                {c('حفظ الملاحظة', 'Save note')}
              </button>
            </form>

            <ol className="space-y-3 text-sm">
              {(inquiry.events || []).map((ev) => (
                <li
                  key={ev.id}
                  className="rounded-lg border-s-2 border-primary bg-muted/40 py-2.5 ps-4 pe-3"
                >
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span className="font-mono font-semibold text-foreground">
                      {ev.kind}
                      {ev.detail?.to
                        ? ` (${ev.detail?.from || '—'} → ${ev.detail?.to})`
                        : ''}
                    </span>
                    <time>
                      {new Date(ev.createdAt).toLocaleString(
                        lang === 'ar' ? 'ar-EG' : 'en-EG',
                        { timeZone: 'Africa/Cairo' },
                      )}
                    </time>
                  </div>
                  {ev.detail?.body && (
                    <p className="mt-1 leading-7">{ev.detail?.body}</p>
                  )}
                </li>
              ))}
            </ol>
          </section>
        </div>

        <aside className="space-y-6">
          <div className="panel space-y-2 bg-card text-sm">
            <h2 className="text-lg font-bold">
              {c('بيانات المرسل', 'Sender snapshot')}
            </h2>
            <p className="font-semibold">
              {inquiry.customerSnapshot?.company ||
                inquiry.customerSnapshot?.name}
            </p>
            <p>{inquiry.customerSnapshot?.name}</p>
            <p dir="ltr">{inquiry.customerSnapshot?.phone}</p>
            {inquiry.customerSnapshot?.email && (
              <p dir="ltr">{inquiry.customerSnapshot.email}</p>
            )}
          </div>

          <div className="panel space-y-4 bg-card">
            <h2 className="text-lg font-bold">
              {c('التعيين وتحديث الحالة', 'Assignment & status')}
            </h2>
            <Field label={c('الأدمن المسؤول', 'Assigned Admin')}>
              <select
                className="control"
                value={assigneeId}
                onChange={(e) => setAssigneeId(e.target.value)}
              >
                <option value="">{c('غير معيّن', 'Unassigned')}</option>
                {(teamQuery.data || [])
                  .filter((m) => m.active)
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.displayName}
                    </option>
                  ))}
              </select>
            </Field>
            <button
              type="button"
              className="btn-outline w-full"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                setErrorMsg('')
                try {
                  await api(`/admin/inquiries/${inquiry.id}/assign`, {
                    method: 'POST',
                    body: {
                      version: inquiry.version,
                      assignedTo: assigneeId || null,
                    },
                  })
                  invalidateLiveQueries('/admin/inquiries')
                  await detailQuery.refresh()
                  setFeedback(c('تم تحديث التعيين.', 'Assignment updated.'))
                } catch (err) {
                  setErrorMsg(formatApiError(err, lang))
                } finally {
                  setBusy(false)
                }
              }}
            >
              {c('حفظ التعيين', 'Save assignment')}
            </button>

            {allowedTransitions.length > 0 && (
              <form
                className="space-y-3 border-t pt-4"
                onSubmit={async (e) => {
                  e.preventDefault()
                  if (busy || !nextStatus) return
                  setBusy(true)
                  setErrorMsg('')
                  try {
                    await api(`/admin/inquiries/${inquiry.id}/transitions`, {
                      method: 'POST',
                      body: {
                        version: inquiry.version,
                        status: nextStatus,
                        reason: reason.trim(),
                      },
                    })
                    setReason('')
                    invalidateLiveQueries('/admin/inquiries')
                    await detailQuery.refresh()
                    setFeedback(c('تم تحديث الحالة.', 'Status updated.'))
                  } catch (err) {
                    setErrorMsg(formatApiError(err, lang))
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                <Field label={c('الحالة التالية', 'Next status')}>
                  <select
                    className="control"
                    value={nextStatus}
                    onChange={(e) => setNextStatus(e.target.value)}
                  >
                    {allowedTransitions.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field
                  label={
                    needsReopenReason
                      ? c(
                          'سبب إعادة الفتح (إلزامي)',
                          'Reopen reason (required)',
                        )
                      : c('ملاحظة (اختياري)', 'Note (optional)')
                  }
                >
                  <input
                    className="control"
                    required={needsReopenReason}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </Field>
                <button
                  type="submit"
                  className="btn-primary w-full"
                  disabled={busy}
                >
                  {c('تنفيذ انتقال الحالة', 'Transition status')}
                </button>
              </form>
            )}
          </div>
        </aside>
      </div>
    </>
  )
}
