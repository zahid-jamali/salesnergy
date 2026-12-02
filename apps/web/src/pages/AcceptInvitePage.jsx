import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useNavigate } from 'react-router';
import { resetPasswordSchema, withPasswordConfirm } from '@salesnergy/shared';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { AuthLayout } from '../components/Layouts.jsx';
import { errorMessage, rememberCompanyCode } from '../lib/forms.js';
import { PASSWORD_HELP } from './password-help.js';

const formSchema = withPasswordConfirm(resetPasswordSchema.omit({ token: true }));

/** Reads the token from the link (#token=...) once, then removes it from the address bar. */
function takeTokenFromUrl() {
  const match = /(?:^#|&)token=([^&]+)/.exec(window.location.hash);
  if (!match) return '';
  window.history.replaceState(null, '', window.location.pathname);
  return decodeURIComponent(match[1]);
}

/** The invited person opens the emailed link and chooses their own password. */
export function AcceptInvitePage() {
  const { api } = useAuth();
  const navigate = useNavigate();
  const [token] = useState(takeTokenFromUrl);
  const [problem, setProblem] = useState('');
  const [linkInvalid, setLinkInvalid] = useState(false);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(formSchema),
    defaultValues: { newPassword: '', confirmPassword: '' },
  });

  if (!token || linkInvalid) {
    return (
      <AuthLayout title="This invitation link does not work">
        <MessageBar kind="error">
          The link may be old, already used or cancelled. Ask the person who invited you to send it
          again.
        </MessageBar>
      </AuthLayout>
    );
  }

  const onSubmit = handleSubmit(async ({ newPassword }) => {
    setProblem('');
    try {
      const { data } = await api.acceptInvitation({ token, password: newPassword });
      // The sign-in page then shows the company code already filled in.
      rememberCompanyCode(data.companyCode);
      navigate('/login', {
        replace: true,
        state: {
          notice: `Welcome! Sign in with ${data.email} and the password you just chose. Your company code is ${data.companyCode}.`,
        },
      });
    } catch (err) {
      if (err?.code === 'INVITATION_INVALID') setLinkInvalid(true);
      else setProblem(errorMessage(err));
    }
  });

  return (
    <AuthLayout title="Join your team" intro="Choose a password to finish setting up your account.">
      {problem && (
        <MessageBar kind="error" className="mb-4">
          {problem}
        </MessageBar>
      )}
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <TextField
          label="Password"
          type="password"
          required
          autoComplete="new-password"
          helper={PASSWORD_HELP}
          error={errors.newPassword?.message}
          autoFocus
          {...register('newPassword')}
        />
        <TextField
          label="Type the password again"
          type="password"
          required
          autoComplete="new-password"
          error={errors.confirmPassword?.message}
          {...register('confirmPassword')}
        />
        <Button type="submit" busy={isSubmitting} busyText="Saving…" className="w-full">
          Save password and continue
        </Button>
      </form>
    </AuthLayout>
  );
}
