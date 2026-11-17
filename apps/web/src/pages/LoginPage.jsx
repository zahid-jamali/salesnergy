import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Link, useLocation, useNavigate } from 'react-router';
import { loginSchema } from '@salesnergy/shared';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { AuthLayout } from '../components/Layouts.jsx';
import { errorMessage, rememberCompanyCode, rememberedCompanyCode } from '../lib/forms.js';

export function LoginPage() {
  const { api, signedIn } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [problem, setProblem] = useState('');
  const companyCode = rememberedCompanyCode();
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(loginSchema),
    defaultValues: { companyCode, identifier: '', password: '' },
  });

  const notice = location.state?.notice;
  const from = typeof location.state?.from === 'string' ? location.state.from : '/';

  const onSubmit = handleSubmit(async (values) => {
    setProblem('');
    try {
      const result = await api.login(values);
      rememberCompanyCode(values.companyCode);
      if (result.twoFactorRequired) {
        navigate('/login/code', { state: { challengeToken: result.challengeToken, from } });
        return;
      }
      signedIn(result.user);
      navigate(from, { replace: true });
    } catch (err) {
      setProblem(errorMessage(err));
    }
  });

  return (
    <AuthLayout title="Sign in" intro="Use the company code your admin gave you.">
      {notice && (
        <MessageBar kind="success" className="mb-4">
          {notice}
        </MessageBar>
      )}
      {problem && (
        <MessageBar kind="error" className="mb-4">
          {problem}
        </MessageBar>
      )}
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <TextField
          label="Company code"
          required
          autoComplete="organization"
          autoCapitalize="characters"
          helper="4 letters or numbers, for example AB3K."
          error={errors.companyCode?.message}
          autoFocus={!companyCode}
          {...register('companyCode')}
        />
        <TextField
          label="Email or mobile number"
          required
          autoComplete="username"
          helper="Mobile number with country code, for example +923001234567."
          error={errors.identifier?.message}
          autoFocus={Boolean(companyCode)}
          {...register('identifier')}
        />
        <TextField
          label="Password"
          type="password"
          required
          autoComplete="current-password"
          error={errors.password?.message}
          {...register('password')}
        />
        <Button type="submit" busy={isSubmitting} busyText="Signing in…" className="w-full">
          Sign in
        </Button>
      </form>
      <div className="mt-5 flex items-center justify-between text-sm">
        <Link to="/forgot-password">Forgot your password?</Link>
        <Link to="/signup" className="font-medium text-ink underline">
          Create account
        </Link>
      </div>
    </AuthLayout>
  );
}
