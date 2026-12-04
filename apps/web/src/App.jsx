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
import { DeskPage } from './pages/DeskPage.jsx';
import { ChatPage } from './pages/ChatPage.jsx';
import { NotificationsPage } from './pages/NotificationsPage.jsx';
import { LoginPage } from './pages/LoginPage.jsx';
import { OnboardingPage } from './pages/OnboardingPage.jsx';
import { ProductsPage } from './pages/ProductsPage.jsx';
import { QuotationEditPage } from './pages/QuotationEditPage.jsx';
import { QuotationPage } from './pages/QuotationPage.jsx';
import { QuotationPrintPage } from './pages/QuotationPrintPage.jsx';
import { QuotationsPage } from './pages/QuotationsPage.jsx';
import { SalesOrderPage } from './pages/SalesOrderPage.jsx';
import { SalesOrdersPage } from './pages/SalesOrdersPage.jsx';
import { TargetsPage } from './pages/TargetsPage.jsx';
import { VendorsPage } from './pages/VendorsPage.jsx';
import { VendorDetailPage } from './pages/VendorDetailPage.jsx';
import { PurchaseOrdersPage } from './pages/PurchaseOrdersPage.jsx';
import { PurchaseOrderPage } from './pages/PurchaseOrderPage.jsx';
import { StockPage } from './pages/StockPage.jsx';
import { DeliveryNotesPage } from './pages/DeliveryNotesPage.jsx';
import { DeliveryNotePage } from './pages/DeliveryNotePage.jsx';
import { ResetPasswordPage } from './pages/ResetPasswordPage.jsx';
import { SecurityPage } from './pages/SecurityPage.jsx';
import { SettingsPage } from './pages/SettingsPage.jsx';
import { SignupPage } from './pages/SignupPage.jsx';
import { TeamPage } from './pages/TeamPage.jsx';
import { TwoFactorPage } from './pages/TwoFactorPage.jsx';
import { VerifyPage } from './pages/VerifyPage.jsx';
import { FinancePage } from './pages/FinancePage.jsx';
import { GlAccountsPage } from './pages/GlAccountsPage.jsx';
import { FiscalPeriodsPage } from './pages/FiscalPeriodsPage.jsx';
import { JournalsPage } from './pages/JournalsPage.jsx';
import { JournalNewPage } from './pages/JournalNewPage.jsx';
import { JournalPage } from './pages/JournalPage.jsx';
import { LedgerPage } from './pages/LedgerPage.jsx';
import { TrialBalancePage } from './pages/TrialBalancePage.jsx';
import { InvoicesPage } from './pages/InvoicesPage.jsx';
import { InvoicePage } from './pages/InvoicePage.jsx';
import { InvoicePrintPage } from './pages/InvoicePrintPage.jsx';
import { MoneyAccountsPage } from './pages/MoneyAccountsPage.jsx';
import {
  BillsPage,
  ExpensesPage,
  ReceiptsPage,
  VendorPaymentsPage,
} from './pages/PaymentListPages.jsx';
import { ReceiptNewPage } from './pages/ReceiptNewPage.jsx';
import { ReceiptPage } from './pages/ReceiptPage.jsx';
import { BillFormPage } from './pages/BillFormPage.jsx';
import { BillPage } from './pages/BillPage.jsx';
import { VendorPaymentNewPage } from './pages/VendorPaymentNewPage.jsx';
import { VendorPaymentPage } from './pages/VendorPaymentPage.jsx';
import { ExpenseFormPage } from './pages/ExpenseFormPage.jsx';
import { ExpensePage } from './pages/ExpensePage.jsx';
import { CreditNotePage } from './pages/CreditNotePage.jsx';
import { ReportPage, ReportsPage } from './pages/ReportsPage.jsx';
import { SalesReportPage } from './pages/SalesReportPage.jsx';
import { DataExchangePage } from './pages/DataExchangePage.jsx';
import { BankReconciliationPage, BankStatementNewPage } from './pages/BankReconciliationPage.jsx';
import { BankStatementPage } from './pages/BankStatementPage.jsx';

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
        <Route path="/desk" element={<DeskPage />} />
        <Route path="/chat" element={<ChatPage />} />
        <Route path="/notifications" element={<NotificationsPage />} />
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
        <Route path="/sales-orders" element={<SalesOrdersPage />} />
        <Route path="/sales-orders/:id" element={<SalesOrderPage />} />
        <Route path="/targets" element={<TargetsPage />} />
        <Route path="/vendors" element={<VendorsPage />} />
        <Route path="/vendors/:id" element={<VendorDetailPage />} />
        <Route path="/purchase-orders" element={<PurchaseOrdersPage />} />
        <Route path="/purchase-orders/:id" element={<PurchaseOrderPage />} />
        <Route path="/delivery-notes" element={<DeliveryNotesPage />} />
        <Route path="/delivery-notes/:id" element={<DeliveryNotePage />} />
        <Route path="/stock" element={<StockPage />} />
        <Route path="/products" element={<ProductsPage />} />
        <Route path="/finance" element={<FinancePage />} />
        <Route path="/finance/accounts" element={<GlAccountsPage />} />
        <Route path="/finance/periods" element={<FiscalPeriodsPage />} />
        <Route path="/finance/journals" element={<JournalsPage />} />
        <Route path="/finance/journals/new" element={<JournalNewPage />} />
        <Route path="/finance/journals/:id" element={<JournalPage />} />
        <Route path="/finance/ledger" element={<LedgerPage />} />
        <Route path="/finance/trial-balance" element={<TrialBalancePage />} />
        <Route path="/finance/reports" element={<ReportsPage />} />
        <Route path="/reports/sales" element={<SalesReportPage />} />
        <Route path="/data-exchange" element={<DataExchangePage />} />
        <Route path="/finance/reports/:name" element={<ReportPage />} />
        <Route path="/finance/bank-reconciliation" element={<BankReconciliationPage />} />
        <Route path="/finance/bank-reconciliation/new" element={<BankStatementNewPage />} />
        <Route path="/finance/bank-reconciliation/:id" element={<BankStatementPage />} />
        <Route path="/invoices" element={<InvoicesPage />} />
        <Route path="/invoices/:id" element={<InvoicePage />} />
        <Route path="/invoices/:id/print" element={<InvoicePrintPage />} />
        <Route path="/finance/money-accounts" element={<MoneyAccountsPage />} />
        <Route path="/receipts" element={<ReceiptsPage />} />
        <Route path="/receipts/new" element={<ReceiptNewPage />} />
        <Route path="/receipts/:id" element={<ReceiptPage />} />
        <Route path="/bills" element={<BillsPage />} />
        <Route path="/bills/new" element={<BillFormPage />} />
        <Route path="/bills/:id" element={<BillPage />} />
        <Route path="/bills/:id/edit" element={<BillFormPage />} />
        <Route path="/vendor-payments" element={<VendorPaymentsPage />} />
        <Route path="/vendor-payments/new" element={<VendorPaymentNewPage />} />
        <Route path="/vendor-payments/:id" element={<VendorPaymentPage />} />
        <Route path="/expenses" element={<ExpensesPage />} />
        <Route path="/expenses/new" element={<ExpenseFormPage />} />
        <Route path="/expenses/:id" element={<ExpensePage />} />
        <Route path="/expenses/:id/edit" element={<ExpenseFormPage />} />
        <Route path="/credit-notes/:id" element={<CreditNotePage />} />
        <Route path="/team" element={<TeamPage />} />
        <Route path="/billing" element={<BillingPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/settings/documents/:docType/preview" element={<DocumentPreviewPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
