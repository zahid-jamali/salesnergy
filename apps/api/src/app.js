// @ts-check
import { createRequireWritable } from './middleware/require-writable.js';
import { createRequireFeature } from './middleware/require-feature.js';
import { customerRoutes } from './modules/customers/routes.js';
import { dealRoutes } from './modules/deals/routes.js';
import { pipelineRoutes } from './modules/pipeline/routes.js';
import { quotationRoutes } from './modules/quotations/routes.js';
import { salesOrderRoutes } from './modules/sales-orders/routes.js';
import { targetRoutes } from './modules/targets/routes.js';
import { vendorRoutes } from './modules/vendors/routes.js';
import { purchaseOrderRoutes } from './modules/purchase-orders/routes.js';
import { stockRoutes } from './modules/stock/routes.js';
import { deliveryNoteRoutes } from './modules/delivery-notes/routes.js';
import { accountingRoutes } from './modules/accounting/routes.js';
import { reportRoutes } from './modules/reports/routes.js';
import { bankRoutes } from './modules/bank/routes.js';
import { createSalesReportingService } from './modules/reports/sales-service.js';
import { salesReportRoutes } from './modules/reports/sales-routes.js';
import { mountDashboard } from './graphql/dashboard.js';
import { createDataExchangeService } from './modules/data-exchange/service.js';
import { createDealService } from './modules/deals/service.js';
import { createDeskService } from './modules/desk/service.js';
import { deskRoutes } from './modules/desk/routes.js';
import { dataExchangeRoutes } from './modules/data-exchange/routes.js';
import { invoiceRoutes } from './modules/invoices/routes.js';
import { receiptRoutes } from './modules/receipts/routes.js';
import { payableRoutes } from './modules/payables/routes.js';
import { catalogRoutes } from './modules/catalog/routes.js';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { pinoHttp } from 'pino-http';
import { requestId } from './middleware/request-id.js';
import { errorHandler, notFound } from './middleware/error-handler.js';
import { authenticate } from './middleware/authenticate.js';
import { healthRoutes } from './modules/health/routes.js';
import { authRoutes } from './modules/auth/routes.js';
import { createAuthService } from './modules/auth/service.js';
import { createTokenService } from './modules/auth/tokens.js';
import { createRequirePermission } from './middleware/require-permission.js';
import { accessRoutes, invitationRoutes } from './modules/access/routes.js';
import { settingsRoutes } from './modules/settings/routes.js';
import { uiConfigRoutes } from './modules/ui-config/routes.js';
import { createUiConfigService } from './modules/ui-config/service.js';
import { createSettingsService } from './modules/settings/service.js';
import { createTemplatesService } from './modules/settings/templates-service.js';
import { createAccessService } from './modules/access/service.js';
import { onboardingRoutes } from './modules/onboarding/routes.js';
import { createOnboardingService } from './modules/onboarding/service.js';
import { createBillingRoutes } from './modules/billing/routes.js';
import { createEntitlementsService } from './modules/billing/service.js';
import { createSmsProvider } from './lib/sms.js';
import { authenticatePlatform } from './middleware/authenticate-platform.js';
import { platformAuthRoutes } from './modules/platform-auth/routes.js';
import { platformBillingRoutes } from './modules/platform-billing/routes.js';
import { createPlatformBillingService } from './modules/platform-billing/service.js';
import { createPlatformAuthService } from './modules/platform-auth/service.js';
import { createPlatformTokenService } from './modules/platform-auth/tokens.js';
import { platformUsersRoutes } from './modules/platform-users/routes.js';
import { createPlatformUsersService } from './modules/platform-users/service.js';
import { platformTenantsRoutes } from './modules/platform-tenants/routes.js';
import { createPlatformTenantsService } from './modules/platform-tenants/service.js';
import { platformPackagesRoutes } from './modules/platform-packages/routes.js';
import { createPlatformPackagesService } from './modules/platform-packages/service.js';
import { platformSupportRoutes, companySupportRoutes } from './modules/platform-support/routes.js';
import { createPlatformSupportService } from './modules/platform-support/service.js';
import { LocalDiskDriver } from './lib/storage/index.js';
import { createFilesService } from './modules/files/service.js';
import { can } from '@salesnergy/permissions';
import { createChatService } from './modules/chat/service.js';
import { chatRoutes } from './modules/chat/routes.js';
import { useChat, useInbox } from './modules/chat/permissions.js';
import { createInboxService } from './modules/notifications/service.js';
import { inboxRoutes } from './modules/notifications/routes.js';
import { createFilesRoutes } from './modules/files/routes.js';

/**
 * Builds the Express app without starting a server, so tests can use it directly.
 * @param {{
 *   config: import('./lib/config.js').Config,
 *   logger: import('pino').Logger,
 *   db: import('knex').Knex,
 *   mailer: import('./lib/mailer.js').Mailer,
 *   sms?: import('./lib/sms.js').SmsProvider,
 *   platformDb?: import('knex').Knex | null,
 *   enqueueDataJob?: (data: {tenantId: string, userId: string, id: string}) => Promise<unknown>,
 *   expireDataJob?: (data: {tenantId: string, userId: string, id: string}, when: Date) => Promise<unknown>,
 *   notifyChat?: (tenantId: string, recipients: string[]) => void,
 *   checkReadiness?: () => Promise<boolean>,
 * }} deps
 */
export function createApp({
  config,
  logger,
  db,
  mailer,
  sms = createSmsProvider(config, logger),
  platformDb = null,
  enqueueDataJob,
  expireDataJob,
  notifyChat,
  checkReadiness = async () => false,
}) {
  const app = express();

  app.disable('x-powered-by');
  // Behind nginx in every deployed environment (docs/architecture/stack-and-structure.md).
  app.set('trust proxy', config.NODE_ENV === 'production' ? 1 : false);

  app.use(requestId);
  app.use(
    pinoHttp({
      logger,
      genReqId: (_req, res) => res.locals.requestId,
      autoLogging: { ignore: (req) => req.url === '/health' || req.url === '/ready' },
    }),
  );
  app.use(helmet());
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  const tokens = createTokenService(config);
  const authService = createAuthService({ db, config, logger, mailer, sms, tokens });
  const requireAuth = authenticate({ tokens, authService });

  app.use(healthRoutes(checkReadiness));
  app.use('/api/v1/auth', authRoutes({ authService, authenticate: requireAuth }));

  // Salesnergy team (admin portal). Own tokens; company tokens never work here. Mounted before the
  // company /api/v1 routers, which require a company login for everything under them.
  const platformTokens = createPlatformTokenService(config);
  const platformAuthService = createPlatformAuthService({
    db,
    config,
    logger,
    tokens: platformTokens,
  });
  const requirePlatformAuth = authenticatePlatform({
    tokens: platformTokens,
    service: platformAuthService,
  });
  app.use(
    '/api/v1/platform/auth',
    platformAuthRoutes({ service: platformAuthService, authenticatePlatform: requirePlatformAuth }),
  );
  // Payment review runs on the separate platform database role (DATABASE_PLATFORM_URL).
  app.use(
    '/api/v1/platform/billing',
    platformBillingRoutes({
      service: createPlatformBillingService({ platformDb }),
      authenticatePlatform: requirePlatformAuth,
    }),
  );

  // Platform users management (Slice 3).
  app.use(
    '/api/v1/platform/users',
    platformUsersRoutes({
      service: createPlatformUsersService({ platformDb: platformDb ?? db, config }),
      authenticatePlatform: requirePlatformAuth,
    }),
  );

  // Platform tenants management (Slice 5).
  app.use(
    '/api/v1/platform/tenants',
    platformTenantsRoutes({
      service: createPlatformTenantsService({ platformDb: platformDb ?? db }),
      authenticatePlatform: requirePlatformAuth,
    }),
  );

  // Platform packages management (Slice 5).
  app.use(
    '/api/v1/platform/packages',
    platformPackagesRoutes({
      service: createPlatformPackagesService({ platformDb: platformDb ?? db }),
      authenticatePlatform: requirePlatformAuth,
    }),
  );

  // Platform support & diagnostics (Slice 7).
  const supportService = createPlatformSupportService({ platformDb: platformDb ?? db, db });
  app.use(
    '/api/v1/platform/support',
    platformSupportRoutes({
      service: supportService,
      authenticatePlatform: requirePlatformAuth,
    }),
  );
  app.use(
    '/api/v1/company/support',
    companySupportRoutes({
      service: supportService,
      authenticate: requireAuth,
      requirePermission: (key) => createRequirePermission(createAccessService({ db }))(key),
    }),
  );

  const entitlementsService = createEntitlementsService({ db });
  const accessService = createAccessService({
    db,
    entitlementsService,
    mailer,
    webAppUrl: config.WEB_APP_URL,
  });
  // Public step of an invitation; mounted before the /api/v1 routers that require a login.
  app.use('/api/v1/invitations', invitationRoutes({ accessService }));
  const requirePermission = createRequirePermission(accessService);
  app.use(
    '/api/v1',
    createBillingRoutes({
      service: entitlementsService,
      db,
      authenticate: requireAuth,
      requirePermission,
    }),
  );

  app.use('/api/v1', accessRoutes({ accessService, authenticate: requireAuth, requirePermission }));
  app.use(
    '/api/v1/ui-config',
    uiConfigRoutes({
      service: createUiConfigService({ db }),
      authenticate: requireAuth,
      requirePermission,
    }),
  );
  app.use(
    '/api/v1/settings',
    settingsRoutes({
      service: createSettingsService({ db }),
      templates: createTemplatesService({ db }),
      authenticate: requireAuth,
      requirePermission,
    }),
  );

  // Goal 13: customers, contact people, brands and products.
  const requireWritable = createRequireWritable(entitlementsService);
  const goal13Deps = {
    db,
    accessService,
    authenticate: requireAuth,
    requirePermission,
    requireWritable,
  };
  app.use('/api/v1', customerRoutes(goal13Deps));
  app.use('/api/v1', catalogRoutes(goal13Deps));
  // Goal 14: deals, pipeline stages and the deal timeline.
  app.use('/api/v1', dealRoutes(goal13Deps));
  app.use('/api/v1', pipelineRoutes(goal13Deps));
  // Goal 15: quotations.
  app.use('/api/v1', quotationRoutes({ ...goal13Deps, entitlementsService }));
  // Goal 16: sales orders and targets.
  app.use('/api/v1', salesOrderRoutes({ ...goal13Deps, entitlementsService }));
  app.use('/api/v1', targetRoutes({ ...goal13Deps, entitlementsService }));
  // Operations (goals 17 and 18) are a package feature: every route signs in first, then checks that the
  // company's package includes operations (403 FEATURE_NOT_IN_PACKAGE otherwise).
  const requireOperations = createRequireFeature(entitlementsService)('operations');
  /** @type {import('express').RequestHandler} */
  const authenticateOperations = (req, res, next) =>
    requireAuth(req, res, (err) => (err ? next(err) : requireOperations(req, res, next)));
  const opsDeps = { ...goal13Deps, entitlementsService, authenticate: authenticateOperations };
  // Goal 17: vendors, purchase orders, goods receipts and stock.
  app.use('/api/v1', vendorRoutes(opsDeps));
  app.use('/api/v1', purchaseOrderRoutes(opsDeps));
  app.use('/api/v1', stockRoutes(opsDeps));
  // Goal 18: delivery notes, proof of delivery and returns.
  app.use('/api/v1', deliveryNoteRoutes(opsDeps));
  // Goal 19: accounting core (chart of accounts, fiscal periods, journals, ledger). Finance is a package
  // feature too: sign in, then the finance feature check (403 FEATURE_NOT_IN_PACKAGE otherwise).
  const requireFinance = createRequireFeature(entitlementsService)('finance');
  /** @type {import('express').RequestHandler} */
  const authenticateFinance = (req, res, next) =>
    requireAuth(req, res, (err) => (err ? next(err) : requireFinance(req, res, next)));
  app.use('/api/v1', accountingRoutes({ ...goal13Deps, authenticate: authenticateFinance }));
  // Goal 21: financial, party, book and tax reports (read-only, same finance feature guard).
  app.use('/api/v1', reportRoutes({ ...goal13Deps, authenticate: authenticateFinance }));
  app.use('/api/v1', bankRoutes({ ...goal13Deps, authenticate: authenticateFinance }));
  const feature = createRequireFeature(entitlementsService);
  const desk = createDeskService({ db, deals: createDealService({ db, accessService }) });
  const chat = createChatService({ db, accessService, entitlementsService, notify: notifyChat });
  const messagingGuards = { authenticate: requireAuth, requirePermission, requireFeature: feature };
  app.use(
    '/api/v1/chat',
    chatRoutes({ ...messagingGuards, service: chat, accessService, entitlementsService }),
  );
  app.use(
    '/api/v1/notifications',
    inboxRoutes({
      ...messagingGuards,
      inbox: createInboxService({ db, chat, desk }),
    }),
  );
  app.locals.verifyChatSocket = async (token) => {
    const auth = await tokens.verifyAccessToken(token);
    if (!auth || !(await authService.isSessionActive(auth))) return null;
    const [{ permissions }, { features }] = await Promise.all([
      accessService.getAccess(auth),
      entitlementsService.getTenantEntitlements(auth.tenantId, auth.userId),
    ]);
    const chatEnabled = features.chat === true && can(permissions, useChat);
    const inboxEnabled = features.notifications === true && can(permissions, useInbox);
    return chatEnabled || inboxEnabled ? { ...auth, chatEnabled } : null;
  };
  app.use(
    '/api/v1/desk',
    deskRoutes({
      service: desk,
      authenticate: requireAuth,
      requirePermission,
      requireFeature: feature,
      accessService,
      entitlementsService,
    }),
  );
  const salesReports = createSalesReportingService({ db, accessService });
  app.use(
    '/api/v1/reports',
    salesReportRoutes({
      service: salesReports,
      authenticate: requireAuth,
      requirePermission,
      accessService,
      entitlementsService,
      requireSales: feature('sales'),
      requireAdvancedReports: feature('advancedReports'),
    }),
  );
  mountDashboard(app, {
    authenticate: requireAuth,
    accessService,
    entitlementsService,
    service: salesReports,
  });
  // Goal 19: invoices, credit notes and tax lines (same finance feature guard).
  app.use('/api/v1', invoiceRoutes({ ...goal13Deps, authenticate: authenticateFinance }));
  // Goal 20: receipts, cheques, money accounts and transfers (same finance feature guard).
  app.use('/api/v1', receiptRoutes({ ...goal13Deps, authenticate: authenticateFinance }));
  // Goal 20 part 2: vendor bills, vendor payments and expenses (same finance feature guard).
  app.use('/api/v1', payableRoutes({ ...goal13Deps, authenticate: authenticateFinance }));

  const onboardingService = createOnboardingService({ db, accessService });
  app.use('/api/v1/onboarding', onboardingRoutes({ onboardingService, authenticate: requireAuth }));

  const storageDriver = new LocalDiskDriver({ storagePath: config.STORAGE_PATH });
  const dataExchange = createDataExchangeService({
    db,
    accessService,
    entitlementsService,
    driver: storageDriver,
    salesReports,
    enqueue: enqueueDataJob,
    scheduleExpiry: expireDataJob,
  });
  app.use(
    '/api/v1/data-exchange',
    dataExchangeRoutes({
      service: dataExchange,
      authenticate: requireAuth,
      requirePermission,
      requireImportExport: feature('importExport'),
      db,
      accessService,
    }),
  );
  const filesService = createFilesService({
    db,
    driver: storageDriver,
    entitlementsService,
    accessService,
    chat,
  });
  app.use(
    '/api/v1',
    createFilesRoutes({
      service: filesService,
      authenticate: requireAuth,
      requirePermission,
      requireWritable,
    }),
  );

  app.use(notFound);
  app.use(errorHandler(logger));
  return app;
}
