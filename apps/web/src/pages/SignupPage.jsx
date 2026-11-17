// @ts-check
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Link, useNavigate } from 'react-router';
import { signupSchema } from '@salesnergy/shared';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { AuthLayout } from '../components/Layouts.jsx';
import { errorMessage, rememberCompanyCode } from '../lib/forms.js';
import { PASSWORD_HELP } from './password-help.js';

export function SignupPage() {
  const { api, signedIn } = useAuth();
  const navigate = useNavigate();
  const [problem, setProblem] = useState('');

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(signupSchema),
    defaultValues: {
      fullName: '',
      email: '',
      phone: '',
      password: '',
      acceptTerms: false,
      honeypot: '',
    },
  });

  const onSubmit = handleSubmit(async (values) => {
    setProblem('');
    try {
      const result = await api.signup(values);
      if (result.companyCode) {
        rememberCompanyCode(result.companyCode);
      }
      signedIn(result.user);
      navigate('/verify', { replace: true });
    } catch (err) {
      setProblem(errorMessage(err));
    }
  });

  return (
    <AuthLayout
      title="Create your account"
      intro="Start running your company's sales, operations, and finance in one place."
    >
      {problem && (
        <MessageBar kind="error" className="mb-4">
          {problem}
        </MessageBar>
      )}

      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        {/* Honeypot field for bot protection */}
        <input
          type="text"
          tabIndex={-1}
          autoComplete="off"
          style={{ display: 'none' }}
          aria-hidden="true"
          {...register('honeypot')}
        />

        <TextField
          label="Full name"
          required
          autoComplete="name"
          error={errors.fullName?.message}
          autoFocus
          {...register('fullName')}
        />

        <TextField
          label="Work email"
          type="email"
          required
          autoComplete="email"
          error={errors.email?.message}
          {...register('email')}
        />

        <TextField
          label="Mobile number"
          required
          autoComplete="tel"
          helper="Pakistani mobile number, for example 0300 1234567."
          error={errors.phone?.message}
          {...register('phone')}
        />

        <TextField
          label="Password"
          type="password"
          required
          autoComplete="new-password"
          helper={PASSWORD_HELP}
          error={errors.password?.message}
          {...register('password')}
        />

        <div className="flex flex-col gap-1">
          <label className="flex items-start gap-2 text-sm text-ink cursor-pointer">
            <input
              type="checkbox"
              className="mt-1 h-4 w-4 rounded-none border-line text-ink focus:ring-1 focus:ring-ink"
              {...register('acceptTerms')}
            />
            <span>I agree to the Salesnergy Terms of Service and Privacy Policy.</span>
          </label>
          {errors.acceptTerms?.message && (
            <p className="text-sm text-ink-error" role="alert">
              {errors.acceptTerms.message}
            </p>
          )}
        </div>

        <Button type="submit" busy={isSubmitting} busyText="Creating account…" className="w-full">
          Create account
        </Button>
      </form>

      <p className="mt-5 text-sm text-ink-secondary">
        Already have an account?{' '}
        <Link to="/login" className="text-ink underline">
          Sign in
        </Link>
      </p>
    </AuthLayout>
  );
}
