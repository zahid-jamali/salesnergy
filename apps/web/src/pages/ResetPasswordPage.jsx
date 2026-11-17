import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Link, useNavigate } from 'react-router';
import { resetPasswordSchema, withPasswordConfirm } from '@salesnergy/shared';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { AuthLayout } from '../components/Layouts.jsx';
import { errorMessage } from '../lib/forms.js';
import { PASSWORD_HELP } from './password-help.js';

const formSchema = withPasswordConfirm(resetPasswordSchema.omit({ token: true }));

/** Reads the token from the link (#token=...) once, then removes it from the address bar. */
function takeTokenFromUrl() {
  const match = /(?:^#|&)token=([^&]+)/.exec(window.location.hash);
  if (!match) return '';
  window.history.replaceState(null, '', window.location.pathname);
  return decodeURIComponent(match[1]);
}

export function ResetPasswordPage() {
  const { api } = useAuth();
  const navigate = useNavigate();
  const [token] = useState(takeTokenFromUrl);
  const [problem, setProblem] = useState('');
  const [linkExpired, setLinkExpired] = useState(false);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(formSchema),
    defaultValues: { newPassword: '', confirmPassword: '' },
  });

  if (!token) {
    return (
      <AuthLayout title="Reset link not found">
        <MessageBar kind="error" className="mb-4">
          This page needs the link from your email. Open the link again, or ask for a new one.
        </MessageBar>
        <Link to="/forgot-password">Send me a new link</Link>
      </AuthLayout>
    );
  }

  const onSubmit = handleSubmit(async ({ newPassword }) => {
    setProblem('');
    try {
      await api.resetPassword({ token, newPassword });
      navigate('/login', {
        replace: true,
        state: { notice: 'Your password has been changed. Sign in with your new password.' },
      });
    } catch (err) {
      setProblem(errorMessage(err));
      setLinkExpired(err?.code === 'RESET_LINK_INVALID');
    }
  });

  return (
    <AuthLayout
      title="Choose a new password"
      intro="After this, you will be signed out on all devices."
    >
      {problem && (
        <MessageBar kind="error" className="mb-4">
          {problem} {linkExpired && <Link to="/forgot-password">Ask for a new link</Link>}
        </MessageBar>
      )}
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <TextField
          label="New password"
          type="password"
          required
          autoComplete="new-password"
          helper={PASSWORD_HELP}
          error={errors.newPassword?.message}
          autoFocus
          {...register('newPassword')}
        />
        <TextField
          label="Type the new password again"
          type="password"
          required
          autoComplete="new-password"
          error={errors.confirmPassword?.message}
          {...register('confirmPassword')}
        />
        <Button type="submit" busy={isSubmitting} busyText="Saving…" className="w-full">
          Save new password
        </Button>
      </form>
    </AuthLayout>
  );
}
