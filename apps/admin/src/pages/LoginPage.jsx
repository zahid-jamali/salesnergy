// @ts-check
import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { usePlatformAuth } from '../auth/PlatformAuthContext.jsx';
import { AuthLayout } from '../components/Layouts.jsx';

export function LoginPage() {
  const { login, completeTwoFactor } = usePlatformAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const [step, setStep] = useState(/** @type {'credentials' | '2fa'} */ ('credentials'));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [isRecoveryCode, setIsRecoveryCode] = useState(false);
  const [challengeToken, setChallengeToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(/** @type {string | null} */ (null));

  const destination = location.state?.from || '/';

  async function handleLoginSubmit(e) {
    e.preventDefault();
    setError(null);
    setBusy(true);

    try {
      const res = await login({ email, password });
      if (res.twoFactorRequired && res.challengeToken) {
        setChallengeToken(res.challengeToken);
        setStep('2fa');
      } else {
        navigate(destination, { replace: true });
      }
    } catch (err) {
      setError(err?.message ?? 'Sign-in failed. Please check your credentials.');
    } finally {
      setBusy(false);
    }
  }

  async function handleTwoFactorSubmit(e) {
    e.preventDefault();
    setError(null);
    setBusy(true);

    try {
      await completeTwoFactor({ challengeToken, code: code.trim(), isRecoveryCode });
      navigate(destination, { replace: true });
    } catch (err) {
      setError(err?.message ?? 'Invalid verification code. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  if (step === '2fa') {
    return (
      <AuthLayout
        title="Two-Step Verification"
        intro={
          isRecoveryCode
            ? 'Enter one of your 10-character backup recovery codes.'
            : 'Enter the 6-digit code from your authenticator app.'
        }
      >
        <form onSubmit={handleTwoFactorSubmit} className="flex flex-col gap-5">
          {error && <MessageBar kind="error">{error}</MessageBar>}

          <TextField
            label={isRecoveryCode ? 'Backup Recovery Code' : 'Authentication Code'}
            required
            autoFocus
            autoComplete="one-time-code"
            placeholder={isRecoveryCode ? 'ABCDE-12345' : '123456'}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            helper={
              isRecoveryCode
                ? 'Each recovery code can only be used once.'
                : '6-digit code from Google Authenticator, 1Password, or similar.'
            }
          />

          <div className="flex flex-col gap-2">
            <Button type="submit" variant="primary" busy={busy} busyText="Verifying…">
              Verify and Continue
            </Button>

            <button
              type="button"
              className="text-xs text-ink-secondary underline hover:text-ink text-left mt-1"
              onClick={() => {
                setIsRecoveryCode(!isRecoveryCode);
                setCode('');
                setError(null);
              }}
            >
              {isRecoveryCode
                ? 'Use 6-digit authenticator code instead'
                : 'Lost your device? Use a backup recovery code'}
            </button>

            <button
              type="button"
              className="text-xs text-ink-secondary underline hover:text-ink text-left mt-2"
              onClick={() => {
                setStep('credentials');
                setCode('');
                setError(null);
              }}
            >
              ← Back to login
            </button>
          </div>
        </form>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Platform Sign In"
      intro="Sign in with your Salesnergy team credentials. 2FA is mandatory."
    >
      <form onSubmit={handleLoginSubmit} className="flex flex-col gap-5">
        {error && <MessageBar kind="error">{error}</MessageBar>}

        <TextField
          label="Email Address"
          type="email"
          required
          autoFocus
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />

        <TextField
          label="Password"
          type="password"
          required
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />

        <Button type="submit" variant="primary" busy={busy} busyText="Signing in…">
          Sign In
        </Button>
      </form>
    </AuthLayout>
  );
}
