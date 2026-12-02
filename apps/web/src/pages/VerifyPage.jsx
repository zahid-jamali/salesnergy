// @ts-check
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { AuthLayout } from '../components/Layouts.jsx';
import { errorMessage } from '../lib/forms.js';

export function VerifyPage() {
  const { user, setUser, api } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const [emailCode, setEmailCode] = useState('');
  const [phoneCode, setPhoneCode] = useState('');
  const [emailError, setEmailError] = useState('');
  const [phoneError, setPhoneError] = useState('');
  const [emailNotice, setEmailNotice] = useState('');
  const [phoneNotice, setPhoneNotice] = useState('');
  const [emailBusy, setEmailBusy] = useState(false);
  const [phoneBusy, setPhoneBusy] = useState(false);
  const [resendEmailCooldown, setResendEmailCooldown] = useState(0);
  const [resendPhoneCooldown, setResendPhoneCooldown] = useState(0);

  // Check for direct email verification link (#token=...)
  useEffect(() => {
    const hash = location.hash;
    if (hash.startsWith('#token=')) {
      const token = decodeURIComponent(hash.slice('#token='.length));
      if (token) {
        // Strip token from address bar for security
        window.history.replaceState(null, '', location.pathname);
        setEmailBusy(true);
        api
          .verifyEmailToken({ token })
          .then((res) => {
            setUser(res.user);
            setEmailNotice('Email verified successfully!');
          })
          .catch((err) => {
            setEmailError(errorMessage(err));
          })
          .finally(() => setEmailBusy(false));
      }
    }
  }, [location.hash, api, setUser, location.pathname]);

  // Timers for resend cooldowns
  useEffect(() => {
    if (resendEmailCooldown <= 0) return;
    const t = setInterval(() => setResendEmailCooldown((s) => s - 1), 1000);
    return () => clearInterval(t);
  }, [resendEmailCooldown]);

  useEffect(() => {
    if (resendPhoneCooldown <= 0) return;
    const t = setInterval(() => setResendPhoneCooldown((s) => s - 1), 1000);
    return () => clearInterval(t);
  }, [resendPhoneCooldown]);

  const handleVerifyEmail = async (e) => {
    e.preventDefault();
    setEmailError('');
    setEmailNotice('');
    if (!/^\d{6}$/.test(emailCode.trim())) {
      setEmailError('Please enter the 6-digit code.');
      return;
    }
    setEmailBusy(true);
    try {
      const res = await api.verifyEmail({ code: emailCode.trim() });
      setUser(res.user);
      setEmailNotice('Email verified successfully!');
    } catch (err) {
      setEmailError(errorMessage(err));
    } finally {
      setEmailBusy(false);
    }
  };

  const handleVerifyPhone = async (e) => {
    e.preventDefault();
    setPhoneError('');
    setPhoneNotice('');
    if (!/^\d{6}$/.test(phoneCode.trim())) {
      setPhoneError('Please enter the 6-digit code.');
      return;
    }
    setPhoneBusy(true);
    try {
      const res = await api.verifyPhone({ code: phoneCode.trim() });
      setUser(res.user);
      setPhoneNotice('Mobile number verified successfully!');
    } catch (err) {
      setPhoneError(errorMessage(err));
    } finally {
      setPhoneBusy(false);
    }
  };

  const handleResendEmail = async () => {
    setEmailError('');
    setEmailNotice('');
    try {
      const res = await api.resendEmailCode();
      setEmailNotice(res.message);
      setResendEmailCooldown(60);
    } catch (err) {
      setEmailError(errorMessage(err));
    }
  };

  const handleResendPhone = async () => {
    setPhoneError('');
    setPhoneNotice('');
    try {
      const res = await api.resendPhoneCode();
      setPhoneNotice(res.message);
      setResendPhoneCooldown(60);
    } catch (err) {
      setPhoneError(errorMessage(err));
    }
  };

  const isEmailVerified = Boolean(user?.emailVerified);
  const isPhoneVerified = !user?.phone || Boolean(user?.phoneVerified);
  const allVerified = isEmailVerified && isPhoneVerified;

  return (
    <AuthLayout
      title="Verify your account"
      intro="Please verify your work email and mobile number before proceeding to company setup."
    >
      {allVerified ? (
        <div className="flex flex-col gap-5 text-center">
          <MessageBar kind="success">
            Both your email and mobile number have been verified!
          </MessageBar>
          <Button
            type="button"
            className="w-full"
            onClick={() => navigate('/onboarding', { replace: true })}
          >
            Continue to company setup
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-6">
          {/* Email Verification Card */}
          <div className="border border-line p-4">
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-base font-bold text-ink">1. Work Email</h2>
              {isEmailVerified ? (
                <span className="text-xs bg-black text-white px-2 py-0.5 font-medium">
                  Verified
                </span>
              ) : (
                <span className="text-xs border border-line px-2 py-0.5 text-ink-secondary">
                  Pending
                </span>
              )}
            </div>
            <p className="text-sm text-ink-secondary mb-3">{user?.email}</p>

            {emailNotice && (
              <MessageBar kind="success" className="mb-3">
                {emailNotice}
              </MessageBar>
            )}
            {emailError && (
              <MessageBar kind="error" className="mb-3">
                {emailError}
              </MessageBar>
            )}

            {!isEmailVerified && (
              <form onSubmit={handleVerifyEmail} className="flex flex-col gap-3">
                <TextField
                  label="6-digit email code"
                  placeholder="123456"
                  maxLength={6}
                  value={emailCode}
                  onChange={(e) => setEmailCode(e.target.value)}
                  disabled={emailBusy}
                />
                <div className="flex items-center gap-3">
                  <Button type="submit" busy={emailBusy} busyText="Verifying…">
                    Verify email
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={resendEmailCooldown > 0 || emailBusy}
                    onClick={handleResendEmail}
                  >
                    {resendEmailCooldown > 0 ? `Resend (${resendEmailCooldown}s)` : 'Resend code'}
                  </Button>
                </div>
              </form>
            )}
          </div>

          {/* SMS Verification Card (people invited without a mobile number have none) */}
          {user?.phone && (
            <div className="border border-line p-4">
              <div className="flex items-center justify-between mb-2">
                <h2 className="text-base font-bold text-ink">2. Mobile Number</h2>
                {isPhoneVerified ? (
                  <span className="text-xs bg-black text-white px-2 py-0.5 font-medium">
                    Verified
                  </span>
                ) : (
                  <span className="text-xs border border-line px-2 py-0.5 text-ink-secondary">
                    Pending
                  </span>
                )}
              </div>
              <p className="text-sm text-ink-secondary mb-3">{user?.phone}</p>

              {phoneNotice && (
                <MessageBar kind="success" className="mb-3">
                  {phoneNotice}
                </MessageBar>
              )}
              {phoneError && (
                <MessageBar kind="error" className="mb-3">
                  {phoneError}
                </MessageBar>
              )}

              {!isPhoneVerified && (
                <form onSubmit={handleVerifyPhone} className="flex flex-col gap-3">
                  <TextField
                    label="6-digit SMS code"
                    placeholder="123456"
                    maxLength={6}
                    value={phoneCode}
                    onChange={(e) => setPhoneCode(e.target.value)}
                    disabled={phoneBusy}
                  />
                  <div className="flex items-center gap-3">
                    <Button type="submit" busy={phoneBusy} busyText="Verifying…">
                      Verify mobile
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={resendPhoneCooldown > 0 || phoneBusy}
                      onClick={handleResendPhone}
                    >
                      {resendPhoneCooldown > 0 ? `Resend (${resendPhoneCooldown}s)` : 'Resend code'}
                    </Button>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>
      )}
    </AuthLayout>
  );
}
