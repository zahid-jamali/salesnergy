import { Navigate, Route, Routes } from 'react-router';
import { PublicOnly, RequireAuth } from './components/Layouts.jsx';
import { AcceptInvitePage } from './pages/AcceptInvitePage.jsx';
import { BillingPage } from './pages/BillingPage.jsx';
import { CustomerDetailPage } from './pages/CustomerDetailPage.jsx';
import { CustomersPage } from './pages/CustomersPage.jsx';
import { DealDetailPage } from './pages/DealDetailPage.jsx';
import { DealsPage } from './pages/DealsPage.jsx';
import { DocumentPreviewPage } from './pages/DocumentPreviewPage.jsx';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage.jsx';
import { HomePage } from './pages/HomePage.jsx';
import { LoginPage } from './pages/LoginPage.jsx';
import { OnboardingPage } from './pages/OnboardingPage.jsx';
import { ProductsPage } from './pages/ProductsPage.jsx';
import { QuotationEditPage } from './pages/QuotationEditPage.jsx';
import { QuotationPage } from './pages/QuotationPage.jsx';
import { QuotationPrintPage } from './pages/QuotationPrintPage.jsx';
import { QuotationsPage } from './pages/QuotationsPage.jsx';
import { ResetPasswordPage } from './pages/ResetPasswordPage.jsx';
import { SecurityPage } from './pages/SecurityPage.jsx';
import { SettingsPage } from './pages/SettingsPage.jsx';
import { SignupPage } from './pages/SignupPage.jsx';
import { TeamPage } from './pages/TeamPage.jsx';
import { TwoFactorPage } from './pages/TwoFactorPage.jsx';
import { VerifyPage } from './pages/VerifyPage.jsx';

export function App() {
  return (
    <Routes>
      <Route element={<PublicOnly />}>
        <Route path="/signup" element={<SignupPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/login/code" element={<TwoFactorPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      </Route>
      {/* Reachable signed in or out: email verification link and password reset must always work. */}
      <Route path="/verify" element={<VerifyPage />} />
      <Route path="/verify/email" element={<VerifyPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/accept-invite" element={<AcceptInvitePage />} />
      <Route element={<RequireAuth />}>
        <Route path="/" element={<HomePage />} />
        <Route path="/onboarding" element={<OnboardingPage />} />
        <Route path="/account/security" element={<SecurityPage />} />
        <Route path="/customers" element={<CustomersPage />} />
        <Route path="/customers/:id" element={<CustomerDetailPage />} />
        <Route path="/deals" element={<DealsPage />} />
        <Route path="/deals/:id" element={<DealDetailPage />} />
        <Route path="/quotations" element={<QuotationsPage />} />
        <Route path="/quotations/:id" element={<QuotationPage />} />
        <Route path="/quotations/:id/edit" element={<QuotationEditPage />} />
        <Route path="/quotations/:id/print" element={<QuotationPrintPage />} />
        <Route path="/products" element={<ProductsPage />} />
        <Route path="/team" element={<TeamPage />} />
        <Route path="/billing" element={<BillingPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/settings/documents/:docType/preview" element={<DocumentPreviewPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
