// @ts-check
// Request schemas for sign-in and account security. Used by the API (validation) and the web app (forms),
// so both always agree. Messages are shown to users: keep them plain.
import { z } from 'zod';

export const PASSWORD_MIN_LENGTH = 10;
// argon2 work grows with input length; the cap stops very long inputs being used to slow the server.
export const PASSWORD_MAX_LENGTH = 128;

const password = z
  .string()
  .min(1, 'Enter your password.')
  .max(PASSWORD_MAX_LENGTH, 'This password is too long.');
const companyCode = z
  .string()
  .trim()
  .min(1, 'Enter your company code.')
  .max(10, 'The company code has 4 letters or numbers.');
// 6-digit app code or a 10-character recovery code (with or without the dash).
const code = z.string().trim().min(6, 'Enter the 6-digit code.').max(20, 'This code is too long.');
// The server applies the full password rules; this only gives fast feedback in forms.
const newPassword = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Use at least ${PASSWORD_MIN_LENGTH} characters.`)
  .max(PASSWORD_MAX_LENGTH, `Use at most ${PASSWORD_MAX_LENGTH} characters.`);

export const loginSchema = z.object({
  companyCode,
  identifier: z.string().trim().min(3, 'Enter your email or mobile number.').max(254),
  password,
});

export const twoFactorLoginSchema = z.object({
  challengeToken: z.string().min(10).max(2000),
  code,
});

export const forgotPasswordSchema = z.object({
  companyCode,
  email: z.string().trim().email('Enter a valid email address.').max(254),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(10).max(200),
  newPassword,
});

export const changePasswordSchema = z.object({
  currentPassword: password,
  newPassword,
});

export const twoFactorSetupSchema = z.object({ password });

export const twoFactorCodeSchema = z.object({ code });

export const disableTwoFactorSchema = z.object({ password, code });

/**
 * Adds a "type it again" field to a form schema that has `newPassword`.
 * @template {z.ZodRawShape} T
 * @param {z.ZodObject<T>} schema
 */
export function withPasswordConfirm(schema) {
  return schema
    .extend({ confirmPassword: z.string() })
    .refine((v) => v.newPassword === v.confirmPassword, {
      path: ['confirmPassword'],
      message: 'The two passwords do not match.',
    });
}
