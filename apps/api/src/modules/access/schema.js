// @ts-check
// Request validation for roles, levels, departments and positions. Unknown fields are stripped.
import { z } from 'zod';
import { SCOPES } from '@salesnergy/permissions';

const name = z.string().trim().min(1, 'Enter a name.').max(100, 'Use at most 100 characters.');
const id = z.string().uuid();

export const idParam = z.object({ id });

const grant = z.object({
  key: z.string().max(100),
  effect: z.enum(['allow', 'deny']).default('allow'),
  scope: z
    .enum(/** @type {[string, ...string[]]} */ ([...SCOPES]))
    .nullable()
    .default(null),
});

export const createRoleSchema = z.object({
  name,
  description: z.string().trim().max(500).nullable().optional(),
  grants: z.array(grant).max(200).default([]),
});

// version: the role version the user started editing (optimistic locking; 409 if someone changed it).
export const updateRoleSchema = z
  .object({
    version: z.number().int().min(1),
    name: name.optional(),
    description: z.string().trim().max(500).nullable().optional(),
    grants: z.array(grant).max(200).optional(),
  })
  .refine((v) => Object.keys(v).length > 1, 'Nothing to change.');

export const userRolesSchema = z.object({ roleIds: z.array(id).max(20) });

export const levelsSchema = z.object({
  levels: z
    .array(z.object({ id: id.optional(), name }))
    .min(1, 'Keep at least one level.')
    .max(50),
});

export const departmentSchema = z.object({ name });

export const positionSchema = z
  .object({
    levelId: id.nullable().optional(),
    departmentId: id.nullable().optional(),
    reportsToId: id.nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change.');

const phone = z
  .string()
  .trim()
  .regex(
    /^\+[1-9][0-9]{7,14}$/,
    'Enter the mobile number with country code, for example +923001234567.',
  );

// Invite: the person chooses their own password from the emailed link, so email is required here.
export const inviteUserSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(1, 'Enter the full name.')
    .max(200, 'Use at most 200 characters.')
    // The name goes into the invitation email: no line breaks or web links.
    .refine((v) => !/[\r\n]|:\/\/|www\./i.test(v), 'Enter just the person’s name.'),
  email: z.string().trim().toLowerCase().email('Enter a valid email address.').max(254),
  phone: phone.nullable().optional(),
  roleIds: z.array(id).max(20).default([]),
  levelId: id.nullable().optional(),
  departmentId: id.nullable().optional(),
  reportsToId: id.nullable().optional(),
});

export const acceptInvitationSchema = z.object({
  token: z.string().min(10).max(200),
  password: z.string().max(128),
});

export const updateUserSchema = z
  .object({
    fullName: z
      .string()
      .trim()
      .min(1, 'Enter full name.')
      .max(200, 'Use at most 200 characters.')
      .refine((v) => !/[\r\n]|:\/\/|www\./i.test(v), 'Enter just the person’s name.')
      .optional(),
    email: z
      .string()
      .trim()
      .email('Enter a valid email address.')
      .max(254)
      .toLowerCase()
      .nullable()
      .optional(),
    phone: z
      .string()
      .trim()
      .regex(/^\+[1-9][0-9]{7,14}$/, 'Enter phone number in E.164 format (e.g. +923001234567).')
      .nullable()
      .optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change.');

export const setUserStatusSchema = z.object({
  status: z.enum(['active', 'disabled']),
});
