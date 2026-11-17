// @ts-check
import { z } from 'zod';

export const packageCodeSchema = z.enum(['free', 'starter', 'growth', 'enterprise']);

export const billingCycleSchema = z.enum(['monthly', 'yearly']);
