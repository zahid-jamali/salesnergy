import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import QRCode from 'qrcode';
import {
  DEFAULT_TIMEZONE,
  changePasswordSchema,
  disableTwoFactorSchema,
  twoFactorCodeSchema,
  twoFactorSetupSchema,
  withPasswordConfirm,
} from '@salesnergy/shared';
import { Button, Fieldset, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { deviceName, errorMessage } from '../lib/forms.js';
import { PASSWORD_HELP } from './password-help.js';

const dateTime = new Intl.DateTimeFormat('en-PK', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: DEFAULT_TIMEZONE,
});

export function SecurityPage() {
  return (
    <>
      <PageHeader
        title="Account security"
        breadcrumb={
          <>
            <Link to="/">Home</Link> / Account security
          </>
        }
      />
      <div className="flex flex-col gap-8">
        <ChangePassword />
        <TwoStepSignIn />
        <Sessions />
      </div>
    </>
  );
}

// ---- Change password -------------------------------------------------------------------------------

const changeSchema = withPasswordConfirm(changePasswordSchema);

function ChangePassword() {
  const { api } = useAuth();
  const queryClient = useQueryClient();
  const [done, setDone] = useState(false);
  const [problem, setProblem] = useState('');
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(changeSchema),
    defaultValues: { currentPassword: '', newPassword: '', confirmPassword: '' },
  });

  const onSubmit = handleSubmit(async ({ currentPassword, newPassword }) => {
    setProblem('');
    setDone(false);
    try {
      await api.changePassword({ currentPassword, newPassword });
      reset();
      setDone(true);
      queryClient.invalidateQueries({ queryKey: ['sessions'] });
    } catch (err) {
      setProblem(errorMessage(err));
    }
  });

  return (
    <Fieldset
      legend="Change password"
      description="You stay signed in here. Other devices are signed out."
    >
      {done && <MessageBar kind="success">Your password has been changed.</MessageBar>}
      {problem && <MessageBar kind="error">{problem}</MessageBar>}
      <form onSubmit={onSubmit} noValidate className="grid gap-4 md:grid-cols-2">
        <TextField
          label="Current password"
          type="password"
          required
          autoComplete="current-password"
          error={errors.currentPassword?.message}
          className="md:col-span-2"
          {...register('currentPassword')}
        />
        <TextField
          label="New password"
          type="password"
          required
          autoComplete="new-password"
          helper={PASSWORD_HELP}
          error={errors.newPassword?.message}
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
        <div className="md:col-span-2">
          <Button type="submit" busy={isSubmitting} busyText="Saving…">
            Change password
          </Button>
        </div>
      </form>
    </Fieldset>
  );
}

// ---- Two-step sign-in ------------------------------------------------------------------------------

function TwoStepSignIn() {
  const { user } = useAuth();
  const [recoveryCodes, setRecoveryCodes] = useState(/** @type {string[] | null} */ (null));

  return (
    <Fieldset
      legend="Two-step sign-in"
      description="After your password, Salesnergy asks for a 6-digit code from an app on your phone (Google Authenticator, Microsoft Authenticator or similar). Someone who learns your password still cannot sign in."
    >
      <p>
        Status: <strong>{user?.twoFactorEnabled ? 'On' : 'Off'}</strong>
      </p>
      {recoveryCodes ? (
        <RecoveryCodes codes={recoveryCodes} onDone={() => setRecoveryCodes(null)} />
      ) : user?.twoFactorEnabled ? (
        <TurnOffTwoStep />
      ) : (
        <TurnOnTwoStep onEnabled={setRecoveryCodes} />
      )}
    </Fieldset>
  );
}

/** @param {{ onEnabled: (codes: string[]) => void }} props */
function TurnOnTwoStep({ onEnabled }) {
  const { api, setUser } = useAuth();
  const [setup, setSetup] = useState(
    /** @type {{ secret: string, otpauthUrl: string } | null} */ (null),
  );
  const [qr, setQr] = useState('');
  const [problem, setProblem] = useState('');

  const passwordForm = useForm({
    resolver: zodResolver(twoFactorSetupSchema),
    defaultValues: { password: '' },
  });
  const codeForm = useForm({
    resolver: zodResolver(twoFactorCodeSchema),
    defaultValues: { code: '' },
  });

  useEffect(() => {
    if (!setup) return;
    QRCode.toDataURL(setup.otpauthUrl, { margin: 1, width: 200 })
      .then(setQr)
      .catch(() => setQr(''));
  }, [setup]);

  const start = passwordForm.handleSubmit(async (values) => {
    setProblem('');
    try {
      setSetup(await api.startTwoFactor(values));
      passwordForm.reset();
    } catch (err) {
      setProblem(errorMessage(err));
    }
  });

  const confirm = codeForm.handleSubmit(async (values) => {
    setProblem('');
    try {
      const { recoveryCodes } = await api.enableTwoFactor(values);
      const { user } = await api.me();
      setUser(user);
      onEnabled(recoveryCodes);
    } catch (err) {
      setProblem(errorMessage(err));
      codeForm.reset({ code: '' });
    }
  });

  if (!setup) {
    return (
      <form onSubmit={start} noValidate className="flex max-w-md flex-col gap-4">
        {problem && <MessageBar kind="error">{problem}</MessageBar>}
        <TextField
          label="Your password"
          type="password"
          required
          autoComplete="current-password"
          helper="We ask again to make sure it is really you."
          error={passwordForm.formState.errors.password?.message}
          {...passwordForm.register('password')}
        />
        <div>
          <Button type="submit" busy={passwordForm.formState.isSubmitting}>
            Turn on two-step sign-in
          </Button>
        </div>
      </form>
    );
  }

  const groupedKey = setup.secret.match(/.{1,4}/g)?.join(' ');
  return (
    <div className="flex flex-col gap-4">
      {problem && <MessageBar kind="error">{problem}</MessageBar>}
      <ol className="list-decimal ps-6">
        <li>Open the authenticator app on your phone and choose to add an account.</li>
        <li>Scan this picture with the app.</li>
        <li>Type the 6-digit code the app shows.</li>
      </ol>
      {qr ? (
        <img
          src={qr}
          alt="QR code to add Salesnergy to your authenticator app"
          className="h-50 w-50 border border-line"
        />
      ) : (
        <p role="status">Preparing the picture…</p>
      )}
      <p className="text-sm">
        Cannot scan? Type this key in the app instead:{' '}
        <code className="font-bold break-all">{groupedKey}</code>
      </p>
      <form onSubmit={confirm} noValidate className="flex max-w-md flex-col gap-4">
        <TextField
          label="6-digit code from the app"
          required
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          error={codeForm.formState.errors.code?.message}
          autoFocus
          {...codeForm.register('code')}
        />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" busy={codeForm.formState.isSubmitting} busyText="Checking…">
            Confirm and turn on
          </Button>
          <Button variant="secondary" onClick={() => setSetup(null)}>
            Cancel
          </Button>
        </div>
      </form>
    </div>
  );
}

/** @param {{ codes: string[], onDone: () => void }} props */
function RecoveryCodes({ codes, onDone }) {
  const download = () => {
    const text = `Salesnergy recovery codes\nEach code works once. Keep them somewhere safe.\n\n${codes.join('\n')}\n`;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = Object.assign(document.createElement('a'), {
      href: url,
      download: 'salesnergy-recovery-codes.txt',
    });
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="flex flex-col gap-4">
      <MessageBar kind="success">Two-step sign-in is now on.</MessageBar>
      <MessageBar kind="warning">
        Save these recovery codes now. You will not see them again. Use one if you lose your phone;
        each code works once.
      </MessageBar>
      <ul className="grid max-w-md grid-cols-2 gap-2 border border-line p-4 font-mono text-lg">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={download}>
          Download as a text file
        </Button>
        <Button onClick={onDone}>I have saved them</Button>
      </div>
    </div>
  );
}

function TurnOffTwoStep() {
  const { api, setUser } = useAuth();
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState('');
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(disableTwoFactorSchema),
    defaultValues: { password: '', code: '' },
  });

  const onSubmit = handleSubmit(async (values) => {
    setProblem('');
    try {
      await api.disableTwoFactor(values);
      const { user } = await api.me();
      setUser(user);
    } catch (err) {
      setProblem(errorMessage(err));
      reset({ password: '', code: '' });
    }
  });

  if (!open) {
    return (
      <div>
        <Button variant="danger" onClick={() => setOpen(true)}>
          Turn off two-step sign-in
        </Button>
      </div>
    );
  }
  return (
    <form onSubmit={onSubmit} noValidate className="flex max-w-md flex-col gap-4">
      <MessageBar kind="warning">
        Your account will be easier to break into. Enter your password and a code to confirm.
      </MessageBar>
      {problem && <MessageBar kind="error">{problem}</MessageBar>}
      <TextField
        label="Your password"
        type="password"
        required
        autoComplete="current-password"
        error={errors.password?.message}
        {...register('password')}
      />
      <TextField
        label="Code from your app (or a recovery code)"
        required
        autoComplete="one-time-code"
        error={errors.code?.message}
        {...register('code')}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="danger" busy={isSubmitting}>
          Yes, turn it off
        </Button>
        <Button variant="secondary" onClick={() => setOpen(false)}>
          Keep it on
        </Button>
      </div>
    </form>
  );
}

// ---- Signed-in devices -----------------------------------------------------------------------------

function Sessions() {
  const { api, signOut } = useAuth();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(/** @type {string | null} */ (null));
  const sessions = useQuery({
    queryKey: ['sessions'],
    queryFn: () => api.sessions().then((r) => r.data),
  });
  const endSession = useMutation({
    mutationFn: (/** @type {string} */ id) => api.endSession(id),
    onSuccess: () => {
      setConfirming(null);
      queryClient.invalidateQueries({ queryKey: ['sessions'] });
    },
  });

  return (
    <Fieldset
      legend="Where you are signed in"
      description="If you see a device you do not know, sign it out and change your password."
    >
      {sessions.isPending && <p role="status">Loading…</p>}
      {sessions.isError && (
        <MessageBar kind="error">
          {errorMessage(sessions.error)}{' '}
          <Button variant="link" onClick={() => sessions.refetch()}>
            Try again
          </Button>
        </MessageBar>
      )}
      {endSession.isError && <MessageBar kind="error">{errorMessage(endSession.error)}</MessageBar>}
      {sessions.data && (
        <ul className="flex flex-col border border-line">
          {sessions.data.map((s) => (
            <li
              key={s.id}
              className="flex flex-wrap items-center gap-3 border-b border-separator p-3 last:border-b-0"
            >
              <div className="min-w-0 grow">
                <p className="font-bold">
                  {deviceName(s.userAgent)}
                  {s.current && (
                    <span className="ms-2 border border-line px-1 text-sm">This device</span>
                  )}
                </p>
                <p className="text-sm text-ink-secondary">
                  Signed in {dateTime.format(new Date(s.startedAt))} · Last used{' '}
                  {dateTime.format(new Date(s.lastSeenAt))}
                </p>
              </div>
              {!s.current &&
                (confirming === s.id ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span>Sign out this device?</span>
                    <Button
                      variant="danger"
                      busy={endSession.isPending}
                      onClick={() => endSession.mutate(s.id)}
                    >
                      Yes, sign out
                    </Button>
                    <Button variant="secondary" onClick={() => setConfirming(null)}>
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <Button variant="secondary" onClick={() => setConfirming(s.id)}>
                    Sign out
                  </Button>
                ))}
            </li>
          ))}
        </ul>
      )}
      <div>
        {confirming === 'all' ? (
          <div className="flex flex-wrap items-center gap-2">
            <span>Sign out on every device, including this one?</span>
            <Button variant="danger" onClick={() => signOut(true)}>
              Yes, sign out everywhere
            </Button>
            <Button variant="secondary" onClick={() => setConfirming(null)}>
              Cancel
            </Button>
          </div>
        ) : (
          <Button variant="secondary" onClick={() => setConfirming('all')}>
            Sign out on all devices
          </Button>
        )}
      </div>
    </Fieldset>
  );
}
