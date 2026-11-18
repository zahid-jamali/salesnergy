// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTestDatabase, hasAdminUrl } from '@salesnergy/db/testing';
import { createApp } from '../../app.js';
import { loadConfig } from '../../lib/config.js';
import { createLogger } from '../../lib/logger.js';
import { createMemoryMailer } from '../../lib/mailer.js';
import { createMemorySmsProvider } from '../../lib/sms.js';

describe.skipIf(!hasAdminUrl)('files storage API (real Postgres & multi-tenant isolation)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDatabase>>} */
  let t;
  let app;
  let tenantAToken;
  let tenantBToken;
  let tempStorageDir;

  const bearer = (token) => ({ authorization: `Bearer ${token}` });

  // Valid file buffers with true magic bytes
  const PNG_BUFFER = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89,
  ]);
  const PDF_BUFFER = Buffer.from(
    '%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n',
    'utf-8',
  );
  const TXT_BUFFER = Buffer.from('Salesnergy invoice audit report note 2026', 'utf-8');
  const SVG_BUFFER = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg"><circle r="10"/></svg>',
    'utf-8',
  );
  const SPOOFED_PNG_BUFFER = Buffer.from('This is pure text claiming to be a png image', 'utf-8');

  beforeAll(async () => {
    t = await createTestDatabase();
    tempStorageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-files-test-'));

    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: t.appUrl,
      JWT_ACCESS_SECRET: 'integration-access-secret-files-12345',
      JWT_REFRESH_SECRET: 'integration-refresh-secret-files-67890',
      WEB_APP_URL: 'https://app.example.test',
      STORAGE_PATH: tempStorageDir,
    });
    const logger = createLogger(config);
    const mailer = createMemoryMailer();
    const sms = createMemorySmsProvider();
    app = createApp({ config, logger, db: t.appDb, mailer, sms });

    // 1. Sign up Owner A (Company A)
    const signupA = await request(app).post('/api/v1/auth/signup').send({
      fullName: 'Farhan Ali',
      email: 'farhan@companya.test',
      phone: '0300 1111111',
      password: 'RiverValley2026Blue!',
      acceptTerms: true,
    });
    expect(signupA.status).toBe(201);
    tenantAToken = signupA.body.accessToken;

    // 2. Sign up Owner B (Company B - separate tenant)
    const signupB = await request(app).post('/api/v1/auth/signup').send({
      fullName: 'Bilal Khan',
      email: 'bilal@companyb.test',
      phone: '0300 2222222',
      password: 'OceanBreeze2026Green!',
      acceptTerms: true,
    });
    expect(signupB.status).toBe(201);
    tenantBToken = signupB.body.accessToken;
  });

  afterAll(async () => {
    if (tempStorageDir && fs.existsSync(tempStorageDir)) {
      try {
        fs.rmSync(tempStorageDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }
    await t?.cleanup();
  });

  it('rejects unauthenticated upload requests with 401', async () => {
    const res = await request(app)
      .post('/api/v1/files/upload')
      .attach('file', PNG_BUFFER, 'test.png');
    expect(res.status).toBe(401);
  });

  it('uploads a valid PNG file with verified magic bytes and returns metadata', async () => {
    const res = await request(app)
      .post('/api/v1/files/upload')
      .set(bearer(tenantAToken))
      .field('module', 'billing')
      .attach('file', PNG_BUFFER, 'payment_proof.png');

    expect(res.status).toBe(201);
    expect(res.body.file).toMatchObject({
      originalName: 'payment_proof.png',
      mimeType: 'image/png',
      extension: '.png',
      sizeBytes: PNG_BUFFER.length,
      module: 'billing',
    });
    expect(res.body.file.id).toBeDefined();
    expect(res.body.file.sha256).toBeDefined();
  });

  it('uploads a valid PDF document', async () => {
    const res = await request(app)
      .post('/api/v1/files/upload')
      .set(bearer(tenantAToken))
      .field('module', 'quotation')
      .attach('file', PDF_BUFFER, 'quotation_specs.pdf');

    expect(res.status).toBe(201);
    expect(res.body.file.mimeType).toBe('application/pdf');
    expect(res.body.file.extension).toBe('.pdf');
  });

  it('uploads a valid plain text note file', async () => {
    const res = await request(app)
      .post('/api/v1/files/upload')
      .set(bearer(tenantAToken))
      .attach('file', TXT_BUFFER, 'notes.txt');

    expect(res.status).toBe(201);
    expect(res.body.file.mimeType).toBe('text/plain');
  });

  it('strictly rejects SVG files for security reasons (XSS prevention)', async () => {
    const res = await request(app)
      .post('/api/v1/files/upload')
      .set(bearer(tenantAToken))
      .attach('file', SVG_BUFFER, 'danger.svg');

    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/SVG files are not permitted/i);
  });

  it('strictly rejects executable script files (.sh, .exe, .js)', async () => {
    const scriptBuffer = Buffer.from('#!/bin/bash\necho dangerous', 'utf-8');
    const res = await request(app)
      .post('/api/v1/files/upload')
      .set(bearer(tenantAToken))
      .attach('file', scriptBuffer, 'payload.sh');

    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/Executable and script files are strictly rejected/i);
  });

  it('rejects extension spoofing where content does not match magic bytes', async () => {
    const res = await request(app)
      .post('/api/v1/files/upload')
      .set(bearer(tenantAToken))
      .attach('file', SPOOFED_PNG_BUFFER, 'fake_image.png');

    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/magic bytes mismatch/i);
  });

  it('allows owner to stream download their uploaded file with safe headers', async () => {
    const uploadRes = await request(app)
      .post('/api/v1/files/upload')
      .set(bearer(tenantAToken))
      .attach('file', PNG_BUFFER, 'download_test.png');
    expect(uploadRes.status).toBe(201);
    const fileId = uploadRes.body.file.id;

    const downloadRes = await request(app)
      .get(`/api/v1/files/${fileId}/download`)
      .set(bearer(tenantAToken));

    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers['content-type']).toBe('image/png');
    expect(downloadRes.headers['content-disposition']).toMatch(/attachment; filename=/);
    expect(downloadRes.headers['x-content-type-options']).toBe('nosniff');
    expect(downloadRes.headers['content-security-policy']).toBe("default-src 'none'");
    expect(Buffer.compare(downloadRes.body, PNG_BUFFER)).toBe(0);
  });

  it('CROSS-TENANT ISOLATION: Tenant B cannot download Tenant A file (returns 404)', async () => {
    // 1. Tenant A uploads a private document
    const uploadRes = await request(app)
      .post('/api/v1/files/upload')
      .set(bearer(tenantAToken))
      .attach('file', PDF_BUFFER, 'secret_tenant_a.pdf');
    expect(uploadRes.status).toBe(201);
    const fileAId = uploadRes.body.file.id;

    // 2. Tenant B attempts to download Tenant A's file
    const downloadRes = await request(app)
      .get(`/api/v1/files/${fileAId}/download`)
      .set(bearer(tenantBToken));

    expect(downloadRes.status).toBe(404);
    expect(downloadRes.body.error.code).toBe('FILE_NOT_FOUND');

    // 3. Tenant B attempts to fetch Tenant A's file metadata
    const metaRes = await request(app).get(`/api/v1/files/${fileAId}`).set(bearer(tenantBToken));

    expect(metaRes.status).toBe(404);

    // 4. Tenant B attempts to delete Tenant A's file
    const deleteRes = await request(app)
      .delete(`/api/v1/files/${fileAId}`)
      .set(bearer(tenantBToken));

    expect(deleteRes.status).toBe(404);
  });

  it('returns tenant storage usage and allows soft deletion to reclaim quota', async () => {
    const uploadRes = await request(app)
      .post('/api/v1/files/upload')
      .set(bearer(tenantAToken))
      .attach('file', PNG_BUFFER, 'to_be_deleted.png');
    expect(uploadRes.status).toBe(201);
    const fileId = uploadRes.body.file.id;

    const usageBefore = await request(app).get('/api/v1/files/usage').set(bearer(tenantAToken));
    expect(usageBefore.status).toBe(200);
    expect(usageBefore.body.usage.usedBytes).toBeGreaterThanOrEqual(PNG_BUFFER.length);
    expect(usageBefore.body.usage.fileCount).toBeGreaterThanOrEqual(1);

    // Delete file
    const deleteRes = await request(app)
      .delete(`/api/v1/files/${fileId}`)
      .set(bearer(tenantAToken));
    expect(deleteRes.status).toBe(200);
    expect(deleteRes.body.deleted).toBe(true);

    // Verify deleted file is no longer accessible
    const fetchRes = await request(app).get(`/api/v1/files/${fileId}`).set(bearer(tenantAToken));
    expect(fetchRes.status).toBe(404);

    // Verify usage is reduced
    const usageAfter = await request(app).get('/api/v1/files/usage').set(bearer(tenantAToken));
    expect(usageAfter.body.usage.fileCount).toBe(usageBefore.body.usage.fileCount - 1);
    expect(usageAfter.body.usage.usedBytes).toBe(
      usageBefore.body.usage.usedBytes - PNG_BUFFER.length,
    );
  });
});
