// Contract tests use intercepted API responses; they do not claim live Auth or persistence.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { productInput, quotationInput } from '../../lib/server/contracts'
import { randomUUID } from 'node:crypto'
const ids = Array.from({ length: 10 }, () => randomUUID())
const base = process.env.BASE_URL || 'http://localhost:3000'
const now = '2026-11-17T12:00:00Z'
const name = { ar: 'منتج اختبار', en: 'Contract product' }
const unit = {
  id: ids[0],
  version: 1,
  code: 'piece',
  name: { ar: 'قطعة', en: 'Piece' },
  precision: 0,
  active: true,
}
const category = {
  id: ids[1],
  version: 1,
  slug: 'oils',
  name,
  status: 'published',
}
const brand = {
  id: ids[2],
  version: 1,
  slug: 'brand',
  name,
  status: 'published',
}
let product: any = {
  id: ids[3],
  version: 1,
  slug: 'contract-product',
  name,
  summary: name,
  description: name,
  applications: { ar: 'تطبيق قديم', en: 'Old application' },
  benefits: name,
  family: 'oils',
  categoryId: category.id,
  brandId: brand.id,
  status: 'draft',
  sectorIds: [],
  specifications: [],
  variants: [
    {
      id: ids[4],
      sku: 'CONTRACT-1',
      label: name,
      unitId: unit.id,
      minQuantity: 1,
      quantityStep: 1,
      availability: 'available',
      active: true,
      specifications: [],
      mediaIds: [],
    },
  ],
}
let request: any = {
  id: ids[5],
  version: 1,
  reference: 'TEST-RFQ',
  locale: 'ar',
  status: 'in_progress',
  assignedTo: null,
  customerSnapshot: { name: 'Test Customer', phone: '+201012345678' },
  createdAt: now,
  items: [
    {
      id: ids[7],
      variantId: ids[4],
      unitId: unit.id,
      quantity: 2,
      snapshot: {
        name,
        sku: 'CONTRACT-1',
        label: name,
        unit: unit.name,
        unitCode: 'piece',
      },
    },
  ],
  events: [
    { id: randomUUID(), kind: 'received', createdAt: now },
    { id: randomUUID(), kind: 'update_follow_up', createdAt: now },
  ],
}
let quotation: any
let conflict = false
let rejectTransition = false
const writes: any[] = []
;(async () => {
  const browser = await chromium.launch({
    executablePath:
      process.env.PLAYWRIGHT_EXECUTABLE_PATH || '/usr/bin/chromium',
    headless: true,
    args: ['--no-sandbox'],
  })
  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    })
    await context.addCookies([{ name: 'mas-lang', value: 'en', url: base }])
    const page = await context.newPage()
    page.on('dialog', (dialog) => dialog.accept())
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.route('**/api/v1/**', async (route) => {
      const req = route.request(),
        url = new URL(req.url()),
        path = url.pathname.replace('/api/v1', ''),
        method = req.method()
      const ok = (data: unknown, status = 200) =>
        route.fulfill({
          status,
          contentType: 'application/json',
          body: JSON.stringify({
            data,
            meta: {
              page: 1,
              pageSize: 48,
              total: Array.isArray(data) ? data.length : 1,
              totalPages: 1,
            },
          }),
        })
      try {
        if (path === '/auth/me' || path === '/admin/me')
          return ok({
            id: ids[9],
            role: 'Admin',
            roles: ['Owner'],
            active: true,
            aal: 'aal2',
          })
        if (path === '/admin/products/' + product.id) {
          if (method === 'GET') return ok(product)
          const input = req.postDataJSON()
          writes.push({ path, ...input })
          if (conflict)
            return route.fulfill({
              status: 409,
              contentType: 'application/json',
              body: JSON.stringify({
                error: { code: 'CONFLICT', message: 'Conflict' },
              }),
            })
          const data = productInput.parse(input.data)
          assert.equal(input.version, product.version)
          product = { ...product, ...data, version: product.version + 1 }
          return ok(product)
        }
        if (path === `/admin/quote-requests/${request.id}/events`) {
          const input = req.postDataJSON()
          assert.equal(input.version, request.version)
          assert.equal(typeof input.body, 'string')
          writes.push({ path, ...input })
          request = {
            ...request,
            version: request.version + 1,
            events: [
              ...request.events,
              {
                id: randomUUID(),
                kind: 'note',
                detail: { body: input.body },
                createdAt: now,
              },
            ],
          }
          return ok(request)
        }
        if (path === `/admin/quote-requests/${request.id}/quotations`) {
          const input = quotationInput.parse(req.postDataJSON())
          writes.push({ path, ...input })
          quotation = {
            ...input,
            id: ids[6],
            version: 1,
            status: 'draft',
            revision: 1,
            requestId: request.id,
            createdAt: now,
          }
          return ok(quotation, 201)
        }
        if (path === `/admin/quotations/${ids[6]}/issue`) {
          const input = req.postDataJSON()
          assert.equal(input.version, quotation.version)
          assert.equal(input.status, 'issued')
          writes.push({ path, ...input })
          quotation = {
            ...quotation,
            status: 'issued',
            version: quotation.version + 1,
            number: 'TEST-Q-1',
            pdfStatus: 'processing',
          }
          return ok(quotation)
        }
        if (path === `/admin/quotations/${ids[6]}`) {
          if (method === 'PATCH') {
            const input = req.postDataJSON()
            const data = quotationInput.parse(input.data)
            quotation = {
              ...quotation,
              ...data,
              version: quotation.version + 1,
            }
            return ok(quotation)
          }
          return ok(quotation)
        }
        if (path === `/admin/quote-requests/${request.id}/transitions`) {
          const input = req.postDataJSON()
          assert.equal(input.version, request.version)
          writes.push({ path, ...input })
          if (rejectTransition) {
            return route.fulfill({
              status: 422,
              contentType: 'application/json',
              body: JSON.stringify({ error: { code: 'RFQ_REASON_REQUIRED', message: 'A reason or approval reference is required.' } }),
            })
          }
          request = {
            ...request,
            version: request.version + 1,
            status: input.status,
            events: [...request.events, {
              id: randomUUID(),
              kind: 'transition',
              detail: { status: input.status, reason: input.reason },
              createdAt: now,
            }],
          }
          return ok(request)
        }
        if (path === `/admin/quote-requests/${request.id}`) {
          if (method === 'PATCH') {
            const input = req.postDataJSON()
            assert.equal(input.version, request.version)
            writes.push({ path, ...input })
            request = { ...request, ...input, version: request.version + 1 }
          }
          return ok(request)
        }
        if (path === '/admin/categories') return ok([category])
        if (path === '/admin/brands') return ok([brand])
        if (path === '/admin/units') return ok([unit])
        if (path === '/admin/products') return ok([product])
        if (path === '/admin/quotations')
          return ok(quotation ? [quotation] : [])
        if (path === '/public/bootstrap')
          return ok({ navigation: [], locations: [], settings: null })
        return ok([])
      } catch (error) {
        errors.push(String(error))
        return route.fulfill({
          status: 422,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'VALIDATION_ERROR', message: String(error) },
          }),
        })
      }
    })
    await page.goto(`${base}/admin/products/${product.id}`, {
      waitUntil: 'networkidle',
    })
    await page
      .getByText('Optional details and advanced settings', { exact: true })
      .click()
    await page
      .getByLabel('Arabic applications (one per line)', { exact: true })
      .fill('تطبيق جديد')
    await page
      .getByRole('button', { name: 'Save changes', exact: true })
      .click()
    await page.getByText('Product saved successfully.').waitFor()
    assert.equal(product.applications.ar, 'تطبيق جديد')
    await page.reload({ waitUntil: 'networkidle' })
    await page
      .getByText('Optional details and advanced settings', { exact: true })
      .click()
    assert.equal(
      await page
        .getByLabel('Arabic applications (one per line)', { exact: true })
        .inputValue(),
      'تطبيق جديد',
    )
    conflict = true
    await page
      .getByLabel('Arabic applications (one per line)', { exact: true })
      .fill('مدخلات محفوظة بعد التعارض')
    await page
      .getByRole('button', { name: 'Save changes', exact: true })
      .click()
    await page
      .getByText(
        'Conflict detected or this record was modified elsewhere. Refresh and try again.',
        { exact: true },
      )
      .waitFor()
    assert.equal(
      await page
        .getByLabel('Arabic applications (one per line)', { exact: true })
        .inputValue(),
      'مدخلات محفوظة بعد التعارض',
    )
    conflict = false
    await page
      .getByRole('button', { name: 'Save changes', exact: true })
      .click()
    await page
      .getByText('Product saved successfully.', { exact: true })
      .waitFor()
    await page.goto(`${base}/admin/quote-requests/${request.id}`, {
      waitUntil: 'networkidle',
    })
    await page
      .getByPlaceholder(
        'Add an internal follow-up note persisted to the database…',
      )
      .fill('Contract note')
    await page.getByRole('button', { name: 'Save note', exact: true }).click()
    await page.getByText('Contract note', { exact: true }).waitFor()
    await page.goto(`${base}/admin/quotations/new?requestId=${request.id}`, {
      waitUntil: 'networkidle',
    })
    await page.getByRole('button', { name: 'Save draft', exact: true }).click()
    await page.waitForURL(`**/admin/quotations/${ids[6]}`)
    assert.equal(quotation.lines[0].description.includes('منتج اختبار'), true)
    assert.equal(quotation.locale, 'ar')
    await page
      .getByRole('button', { name: 'Issue & freeze', exact: true })
      .click()
    await page.getByText('TEST-Q-1', { exact: false }).first().waitFor()
    assert.equal(quotation.pdfStatus, 'processing')
    assert.equal(
      await page
        .getByRole('button', { name: 'Download Official PDF', exact: true })
        .count(),
      0,
    )
    await context.addCookies([{ name: 'mas-lang', value: 'ar', url: base }])
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${base}/admin/quote-requests/${request.id}`, { waitUntil: 'networkidle' })
    const nextStatus = page.getByLabel('الحالة التالية', { exact: true })
    const confirmStatus = page.getByRole('button', { name: 'تأكيد تغيير الحالة', exact: true })
    const writeCount = writes.length
    await nextStatus.waitFor()
    await page.getByText('تم استلام الطلب', { exact: true }).waitFor()
    await page.getByText('تم تحديث بيانات إدارة الطلب', { exact: true }).waitFor()
    assert.equal(await nextStatus.inputValue(), '')
    assert.deepEqual(await nextStatus.locator('option').allTextContents(), [
      'اختر الحالة التالية', 'بانتظار العميل', 'تم تقديم عرض', 'غير ناجح', 'ملغى',
    ])
    await nextStatus.selectOption('quoted')
    await page.getByText('أصدر عرض سعر للطلب وسجّل إرساله للعميل أولًا.').waitFor()
    assert.equal(await confirmStatus.isDisabled(), true)
    await nextStatus.selectOption('awaiting_customer')
    const reason = page.getByLabel('سبب الانتقال (إلزامي)', { exact: true })
    assert.equal(await reason.getAttribute('required'), '')
    assert.equal(await confirmStatus.isDisabled(), true)
    await reason.fill('  س  ')
    assert.equal(await confirmStatus.isDisabled(), true)
    assert.equal(writes.length, writeCount)
    await reason.fill('بانتظار الكمية النهائية')
    rejectTransition = true
    await confirmStatus.click()
    await page.getByRole('alert').filter({ hasText: 'اكتب سبب الانتقال أو مرجع الموافقة' }).waitFor()
    assert.equal(await reason.inputValue(), 'بانتظار الكمية النهائية')
    rejectTransition = false
    await confirmStatus.click()
    await page.getByText('تم تحديث حالة الطلب وتسجيل الحدث.').waitFor()
    await page.getByText('تم تغيير الحالة', { exact: true }).waitFor()
    await page.getByText('السبب — بانتظار الكمية النهائية', { exact: true }).waitFor()
    assert.equal(await nextStatus.inputValue(), '')

    quotation = { ...quotation, status: 'sent' }
    await page.reload({ waitUntil: 'networkidle' })
    await nextStatus.selectOption('quoted')
    await confirmStatus.click()
    await page.getByText('تم تحديث حالة الطلب وتسجيل الحدث.').waitFor()
    assert.equal(request.status, 'quoted')
    const followUp = page.getByRole('heading', { name: 'المتابعة وربط العميل' })
    const timeline = page.getByRole('heading', { name: 'السجل الزمني والملاحظات الداخلية' })
    assert.ok((await followUp.boundingBox())!.y > (await timeline.boundingBox())!.y)
    await page.getByLabel('التاريخ', { exact: true }).fill('2027-02-12')
    await page.getByLabel('الساعة', { exact: true }).fill('١٤٣٠')
    await page.getByLabel('تغيير الأولوية', { exact: true }).selectOption('urgent')
    await page.getByRole('button', { name: 'حفظ الأولوية', exact: true }).click()
    await page.getByText('تم حفظ الأولوية.', { exact: true }).waitFor()
    assert.deepEqual(Object.keys(writes.at(-1)).sort(), ['path', 'priority', 'version'])
    assert.equal(await page.getByLabel('الساعة', { exact: true }).inputValue(), '١٤٣٠')
    await page.getByRole('button', { name: 'حفظ المتابعة والربط', exact: true }).click()
    await page.getByText('تم حفظ المتابعة والربط.', { exact: true }).waitFor()
    assert.deepEqual(Object.keys(writes.at(-1)).sort(), ['contactId', 'followUpAt', 'path', 'version'])
    assert.ok(typeof request.followUpAt === 'string' && Number.isFinite(Date.parse(request.followUpAt)))
    for (const width of [320, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      for (const field of [nextStatus, page.getByLabel('تغيير الأولوية'), page.getByLabel('التاريخ')]) {
        const box = await field.boundingBox()
        assert.ok(box && box.x >= 0 && box.x + box.width <= width, `Request field overflows at ${width}px`)
      }
    }
    assert.deepEqual(errors, [])
    console.log(
      `PASS: product editing and conflict recovery, versioned notes, quotation draft and issue, Arabic request workflow and priority (${writes.length} intercepted writes).`,
    )
  } finally {
    await browser.close()
  }
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
