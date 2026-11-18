// @ts-check
import { Navigate, Route, Routes } from 'react-router';
import { PublicOnly, RequirePlatformAuth } from './components/Layouts.jsx';
import { LoginPage } from './pages/LoginPage.jsx';
import { DashboardPage } from './pages/DashboardPage.jsx';
import { PaymentsPage } from './pages/PaymentsPage.jsx';
import { TenantsPage } from './pages/TenantsPage.jsx';
import { PackagesPage } from './pages/PackagesPage.jsx';
import { TeamPage } from './pages/TeamPage.jsx';
import { SupportPage } from './pages/SupportPage.jsx';

export function App() {
  return (
    <Routes>
      {/* Public routes (login screen, redirects if already authenticated) */}
      <Route element={<PublicOnly />}>
        <Route path="/login" element={<LoginPage />} />
      </Route>

      {/* Protected routes (requires platform authentication) */}
      <Route element={<RequirePlatformAuth />}>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/payments" element={<PaymentsPage />} />
        <Route path="/tenants" element={<TenantsPage />} />
        <Route path="/packages" element={<PackagesPage />} />
        <Route path="/team" element={<TeamPage />} />
        <Route path="/support" element={<SupportPage />} />
      </Route>

      {/* Catch-all redirect */}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
