// @ts-check
// Request validation. The schemas live in @salesnergy/shared so the web forms use the same rules.
// z.object strips unknown fields. Lengths are capped before any hashing work.
import { z } from 'zod';

export {
  loginSchema,
  twoFactorLoginSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  changePasswordSchema,
  twoFactorSetupSchema,
  twoFactorCodeSchema,
  disableTwoFactorSchema,
  signupSchema,
  verifyOtpSchema,
  verifyEmailTokenSchema,
} from '@salesnergy/shared';

export const sessionIdParam = z.object({ id: z.string().uuid() });
