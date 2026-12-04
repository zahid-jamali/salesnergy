import { createSchema, createYoga } from 'graphql-yoga';
import DataLoader from 'dataloader';
import { GraphQLError } from 'graphql';
import { DASHBOARD_QUERY, salesReportFiltersSchema } from '@salesnergy/shared';
import { can } from '@salesnergy/permissions';
import { z } from 'zod';
import { AppError } from '../lib/errors.js';

const requestSchema = z.strictObject({
  operationName: z.literal('SalesDashboard').optional(),
  query: z.literal(DASHBOARD_QUERY),
  variables: z.strictObject({ from: z.string(), to: z.string() }),
});

export function mountDashboard(app, { authenticate, accessService, entitlementsService, service }) {
  const yoga = createYoga({
    graphqlEndpoint: '/graphql',
    graphiql: false,
    landingPage: false,
    cors: false,
    batching: false,
    context: ({ res }) => {
      const { auth, access } = res.locals;
      return {
        summary: new DataLoader(
          (ranges) =>
            Promise.all(ranges.map((range) => service.dashboard(auth, access.permissions, range))),
          {
            maxBatchSize: 1,
            cacheKeyFn: ({ from, to }) => `${from}/${to}`,
          },
        ),
      };
    },
    schema: createSchema({
      typeDefs: `
        type SalesTotal { currency: String!, count: Int!, amount: String! }
        type PipelineCount { name: String!, count: Int! }
        type TargetProgress { name: String!, amount: String!, achieved: String!, currency: String!, periodStart: String!, periodEnd: String! }
        type Dashboard { sales: [SalesTotal!], pipeline: [PipelineCount!], targets: [TargetProgress!] }
        type Query { dashboard(from: String!, to: String!): Dashboard! }
      `,
      resolvers: {
        Query: {
          dashboard: (_parent, args, { summary }) => {
            const filters = salesReportFiltersSchema.safeParse(args);
            if (!filters.success)
              throw new GraphQLError('Choose a valid dashboard date range.', {
                extensions: { code: 'INVALID_DATE_RANGE' },
              });
            return summary.load(filters.data);
          },
        },
      },
    }),
  });
  app.post(
    '/graphql',
    authenticate,
    async (req, res, next) => {
      res.set('Cache-Control', 'no-store');
      if (!requestSchema.safeParse(req.body).success) {
        throw new AppError(
          'UNKNOWN_DASHBOARD_OPERATION',
          400,
          'This dashboard query is not supported.',
        );
      }
      const auth = res.locals.auth;
      const entitlements = await entitlementsService.getTenantEntitlements(
        auth.tenantId,
        auth.userId,
      );
      if (entitlements.features.sales !== true)
        throw new AppError(
          'FEATURE_NOT_IN_PACKAGE',
          403,
          'Your company plan does not include sales.',
        );
      res.locals.access = await accessService.getAccess(auth);
      if (
        !['sales.order.view', 'crm.deal.view', 'sales.target.view'].some((key) =>
          can(res.locals.access.permissions, key),
        )
      ) {
        throw new AppError('FORBIDDEN', 403, 'You do not have access to the sales dashboard.');
      }
      next();
    },
    yoga,
  );
}
