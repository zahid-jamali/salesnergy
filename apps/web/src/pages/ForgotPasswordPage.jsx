import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Link } from 'react-router';
import { forgotPasswordSchema } from '@salesnergy/shared';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { AuthLayout } from '../components/Layouts.jsx';
import { errorMessage, rememberedCompanyCode } from '../lib/forms.js';

export function ForgotPasswordPage() {
  const { api } = useAuth();
  const [sent, setSent] = useState('');
  const [problem, setProblem] = useState('');
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(forgotPasswordSchema),
    defaultValues: { companyCode: rememberedCompanyCode(), email: '' },
  });

  const onSubmit = handleSubmit(async (values) => {
    setProblem('');
    try {
      const res = await api.forgotPassword(values);
      setSent(res.message);
    } catch (err) {
      setProblem(errorMessage(err));
    }
  });

  if (sent) {
    return (
      <AuthLayout title="Check your email">
        <MessageBar kind="success" className="mb-4">
          {sent}
        </MessageBar>
        <p className="mb-4">
          The link works for 30 minutes. If nothing arrives in a few minutes, check your spam folder
          or ask your company admin.
        </p>
        <Link to="/login">Back to sign in</Link>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Forgot your password?"
      intro="Enter your company code and the email you use for Salesnergy. We will email you a link to choose a new password."
    >
      {problem && (
        <MessageBar kind="error" className="mb-4">
          {problem}
        </MessageBar>
      )}
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <TextField
          label="Company code"
          required
          autoCapitalize="characters"
          error={errors.companyCode?.message}
          {...register('companyCode')}
        />
        <TextField
          label="Email"
          type="email"
          required
          autoComplete="email"
          error={errors.email?.message}
          autoFocus
          {...register('email')}
        />
        <Button type="submit" busy={isSubmitting} busyText="Sending…" className="w-full">
          Send reset link
        </Button>
      </form>
      <p className="mt-5">
        <Link to="/login">Back to sign in</Link>
      </p>
    </AuthLayout>
  );
}
