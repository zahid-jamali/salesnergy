import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { twoFactorCodeSchema } from '@salesnergy/shared';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { AuthLayout } from '../components/Layouts.jsx';
import { errorMessage } from '../lib/forms.js';

/** Second sign-in step for users with two-step sign-in. The challenge comes from the previous page only. */
export function TwoFactorPage() {
  const { api, signedIn } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const challengeToken = location.state?.challengeToken;
  const from = typeof location.state?.from === 'string' ? location.state.from : '/';
  const [problem, setProblem] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm({ resolver: zodResolver(twoFactorCodeSchema), defaultValues: { code: '' } });

  if (typeof challengeToken !== 'string') return <Navigate to="/login" replace />;

  const onSubmit = handleSubmit(async ({ code }) => {
    setProblem('');
    try {
      const result = await api.completeTwoFactor({ challengeToken, code });
      signedIn(result.user);
      navigate(from, { replace: true });
    } catch (err) {
      if (err?.code === 'CHALLENGE_EXPIRED') {
        navigate('/login', { replace: true, state: { from } });
        return;
      }
      setProblem(errorMessage(err));
      reset({ code: '' });
    }
  });

  return (
    <AuthLayout
      title="Enter your sign-in code"
      intro={
        useRecovery
          ? 'Type one of the recovery codes you saved when you turned on two-step sign-in. Each code works once.'
          : 'Open your authenticator app and type the 6-digit code for Salesnergy.'
      }
    >
      {problem && (
        <MessageBar kind="error" className="mb-4">
          {problem}
        </MessageBar>
      )}
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        {useRecovery ? (
          <TextField
            key="recovery"
            label="Recovery code"
            required
            autoComplete="off"
            autoCapitalize="characters"
            helper="For example ABCDE-23456."
            error={errors.code?.message}
            autoFocus
            {...register('code')}
          />
        ) : (
          <TextField
            key="app"
            label="6-digit code"
            required
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            error={errors.code?.message}
            autoFocus
            {...register('code')}
          />
        )}
        <Button type="submit" busy={isSubmitting} busyText="Checking…" className="w-full">
          Continue
        </Button>
      </form>
      <div className="mt-5 flex flex-col gap-2">
        <Button
          variant="link"
          className="self-start"
          onClick={() => {
            setUseRecovery((v) => !v);
            setProblem('');
            reset({ code: '' });
          }}
        >
          {useRecovery
            ? 'Use the code from my app instead'
            : 'I do not have my phone (use a recovery code)'}
        </Button>
        <Link to="/login">Back to sign in</Link>
      </div>
    </AuthLayout>
  );
}
