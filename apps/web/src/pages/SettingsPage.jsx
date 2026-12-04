// @ts-check
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Fieldset, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import {
  BUSINESS_TYPES,
  COMPANY_SIZES,
  CURRENCIES,
  DATE_FORMATS,
  DASHBOARD_WIDGETS,
  DOCUMENT_TYPES,
  DOCUMENT_TYPE_LABELS,
  formatDocumentNumber,
  INDUSTRIES,
} from '@salesnergy/shared';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';
import { RoleWidgetSettings, WidgetFields } from '../reporting/WidgetSettings.jsx';

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export function SettingsPage() {
  const { api } = useAuth();
  const [activeTab, setActiveTab] = useState('company'); // 'company' | 'numbering' | 'appearance' | 'templates'

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // 1. Company profile settings state
  const [companyVersion, setCompanyVersion] = useState(0);
  const [companyForm, setCompanyForm] = useState({
    legalName: '',
    brandName: '',
    businessType: 'trader',
    industry: 'it_hardware',
    companySize: '1_5',
    ntn: '',
    strn: '',
    registrationNumber: '',
    website: '',
    headOfficeAddress: '',
    city: '',
    country: 'Pakistan',
    contactPhone: '',
    contactEmail: '',
    billingAddress: '',
    shippingAddress: '',
    baseCurrency: 'PKR',
    fiscalYearStartMonth: 7,
    timezone: 'Asia/Karachi',
    dateFormat: 'DD/MM/YYYY',
    salesTaxRate: '18',
    withholdingTaxRate: '4.5',
  });

  // 2. Numbering series state
  const [numberSeries, setNumberSeries] = useState(/** @type {any[]} */ ([]));

  // 3. UI config appearance state
  const queryClient = useQueryClient();
  const [uiConfigVersion, setUiConfigVersion] = useState(0);
  const [uiConfigForm, setUiConfigForm] = useState({
    textSize: 'normal',
    density: 'comfortable',
    labels: {
      customer: 'Customer',
      contact: 'Contact',
      deal: 'Deal',
      quotation: 'Quotation',
      salesOrder: 'Sales order',
      product: 'Product',
      vendor: 'Vendor',
    },
    logoFileId: /** @type {string | null} */ (null),
    dashboardWidgets: [...DASHBOARD_WIDGETS],
  });

  // 4. Document templates state
  const [selectedDocType, setSelectedDocType] = useState('invoice');
  const [templateVersion, setTemplateVersion] = useState(0);
  const [templateForm, setTemplateForm] = useState({
    headerTitle: '',
    showLogo: true,
    showCompanyTaxNumbers: true,
    introNote: '',
    terms: '',
    bankDetails: '',
    footerNote: '',
    signatoryName: '',
    signatoryTitle: '',
  });

  const clearMessages = () => {
    setError('');
    setSuccess('');
  };

  // Load Company Profile & Regional Settings
  const loadCompanySettings = useCallback(async () => {
    try {
      const res = await api.getCompanySettings();
      if (res?.data) {
        setCompanyVersion(res.data.version || 1);
        setCompanyForm((prev) => ({
          ...prev,
          legalName: res.data.legalName ?? '',
          brandName: res.data.brandName ?? '',
          businessType: res.data.businessType ?? 'trader',
          industry: res.data.industry ?? 'it_hardware',
          companySize: res.data.companySize ?? '1_5',
          ntn: res.data.ntn ?? '',
          strn: res.data.strn ?? '',
          registrationNumber: res.data.registrationNumber ?? '',
          website: res.data.website ?? '',
          headOfficeAddress: res.data.headOfficeAddress ?? '',
          city: res.data.city ?? '',
          country: res.data.country ?? 'Pakistan',
          contactPhone: res.data.contactPhone ?? '',
          contactEmail: res.data.contactEmail ?? '',
          billingAddress: res.data.billingAddress ?? '',
          shippingAddress: res.data.shippingAddress ?? '',
          baseCurrency: res.data.baseCurrency ?? 'PKR',
          fiscalYearStartMonth: res.data.fiscalYearStartMonth ?? 7,
          timezone: res.data.timezone ?? 'Asia/Karachi',
          dateFormat: res.data.dateFormat ?? 'DD/MM/YYYY',
          salesTaxRate: String(res.data.salesTaxRate ?? '18'),
          withholdingTaxRate: String(res.data.withholdingTaxRate ?? '4.5'),
        }));
      }
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [api]);

  // Load Numbering Series
  const loadNumberSeries = useCallback(async () => {
    try {
      const res = await api.getNumberSeries();
      if (res?.data?.series) {
        setNumberSeries(res.data.series);
      }
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [api]);

  // Load Company UI Config
  const loadUiConfig = useCallback(async () => {
    try {
      const res = await api.getCompanyUiConfig();
      if (res?.data) {
        setUiConfigVersion(res.data.company?.version ?? 0);
        const cfg = res.data.company?.config ?? {};
        setUiConfigForm({
          ...cfg,
          textSize: cfg.textSize ?? 'normal',
          density: cfg.density ?? 'comfortable',
          labels: {
            customer: cfg.labels?.customer ?? 'Customer',
            contact: cfg.labels?.contact ?? 'Contact',
            deal: cfg.labels?.deal ?? 'Deal',
            quotation: cfg.labels?.quotation ?? 'Quotation',
            salesOrder: cfg.labels?.salesOrder ?? 'Sales order',
            product: cfg.labels?.product ?? 'Product',
            vendor: cfg.labels?.vendor ?? 'Vendor',
          },
          logoFileId: cfg.logoFileId ?? null,
          dashboardWidgets: cfg.dashboardWidgets ?? [...DASHBOARD_WIDGETS],
        });
      }
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [api]);

  // Load Document Template for selected type
  const loadTemplate = useCallback(
    async (type) => {
      try {
        const res = await api.getDocumentTemplate(type);
        if (res?.data) {
          setTemplateVersion(res.data.version || 1);
          const t = res.data.template || {};
          setTemplateForm({
            headerTitle: t.headerTitle ?? '',
            showLogo: t.showLogo ?? true,
            showCompanyTaxNumbers: t.showCompanyTaxNumbers ?? true,
            introNote: t.introNote ?? '',
            terms: t.terms ?? '',
            bankDetails: t.bankDetails ?? '',
            footerNote: t.footerNote ?? '',
            signatoryName: t.signatoryName ?? '',
            signatoryTitle: t.signatoryTitle ?? '',
          });
        }
      } catch (err) {
        setError(errorMessage(err));
      }
    },
    [api],
  );

  useEffect(() => {
    setLoading(true);
    Promise.all([
      loadCompanySettings(),
      loadNumberSeries(),
      loadUiConfig(),
      loadTemplate(selectedDocType),
    ]).finally(() => setLoading(false));
  }, [loadCompanySettings, loadNumberSeries, loadUiConfig, loadTemplate, selectedDocType]);

  // Handlers for Saving
  const handleSaveCompany = async (e) => {
    e.preventDefault();
    clearMessages();
    setSaving(true);
    try {
      const res = await api.updateCompanySettings({
        ...companyForm,
        fiscalYearStartMonth: Number(companyForm.fiscalYearStartMonth),
        version: companyVersion,
      });
      if (res?.data?.version) setCompanyVersion(res.data.version);
      setSuccess('Company details and settings saved successfully.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveNumbering = async (e) => {
    e.preventDefault();
    clearMessages();
    setSaving(true);
    try {
      const payload = numberSeries.map((s) => ({
        docType: s.docType,
        prefix: s.prefix.trim().toUpperCase(),
        padding: Number(s.padding),
      }));
      const res = await api.updateNumberSeries(payload);
      if (res?.data?.series) setNumberSeries(res.data.series);
      setSuccess('Document number series updated successfully.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveUiConfig = async (e) => {
    e.preventDefault();
    clearMessages();
    setSaving(true);
    try {
      const res = await api.saveCompanyUiConfig(uiConfigForm, uiConfigVersion);
      if (res?.data?.company) setUiConfigVersion(res.data.company.version);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['ui-config'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard-role-settings'] }),
      ]);
      setSuccess('Company appearance settings saved successfully.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleResetUiConfig = async () => {
    if (!window.confirm('Reset company appearance and renamed words back to default?')) return;
    clearMessages();
    setSaving(true);
    try {
      const res = await api.resetCompanyUiConfig(uiConfigVersion);
      if (res?.data?.version) setUiConfigVersion(res.data.version);
      await loadUiConfig();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['ui-config'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard-role-settings'] }),
      ]);
      setSuccess('Appearance settings reset to default.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveTemplate = async (e) => {
    e.preventDefault();
    clearMessages();
    setSaving(true);
    try {
      const res = await api.saveDocumentTemplate(selectedDocType, templateForm, templateVersion);
      if (res?.data?.version) setTemplateVersion(res.data.version);
      setSuccess(
        `${DOCUMENT_TYPE_LABELS[selectedDocType] || 'Document'} template saved successfully.`,
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleResetTemplate = async () => {
    const label = DOCUMENT_TYPE_LABELS[selectedDocType] || 'Document';
    if (!window.confirm(`Reset the ${label} template back to standard setup defaults?`)) return;
    clearMessages();
    setSaving(true);
    try {
      const res = await api.resetDocumentTemplate(selectedDocType, templateVersion);
      if (res?.data?.version) setTemplateVersion(res.data.version);
      await loadTemplate(selectedDocType);
      setSuccess(`${label} template reset to standard defaults.`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="p-8 text-center" role="status">
        <p className="text-ink-secondary">Loading settings…</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Company Settings"
        description="Manage your company profile, document numbering, appearance, and printable document layouts."
      />

      {error && <MessageBar kind="error">{error}</MessageBar>}
      {success && <MessageBar kind="success">{success}</MessageBar>}

      {/* Tabs */}
      <nav aria-label="Settings navigation" className="flex border-b border-line">
        <button
          type="button"
          onClick={() => {
            clearMessages();
            setActiveTab('company');
          }}
          className={`border-b-2 px-4 py-2 font-medium text-sm transition-colors ${
            activeTab === 'company'
              ? 'border-ink text-ink font-bold'
              : 'border-transparent text-ink-secondary hover:text-ink'
          }`}
        >
          Company Profile
        </button>
        <button
          type="button"
          onClick={() => {
            clearMessages();
            setActiveTab('numbering');
          }}
          className={`border-b-2 px-4 py-2 font-medium text-sm transition-colors ${
            activeTab === 'numbering'
              ? 'border-ink text-ink font-bold'
              : 'border-transparent text-ink-secondary hover:text-ink'
          }`}
        >
          Document Numbers
        </button>
        <button
          type="button"
          onClick={() => {
            clearMessages();
            setActiveTab('appearance');
          }}
          className={`border-b-2 px-4 py-2 font-medium text-sm transition-colors ${
            activeTab === 'appearance'
              ? 'border-ink text-ink font-bold'
              : 'border-transparent text-ink-secondary hover:text-ink'
          }`}
        >
          Appearance & Look
        </button>
        <button
          type="button"
          onClick={() => {
            clearMessages();
            setActiveTab('templates');
          }}
          className={`border-b-2 px-4 py-2 font-medium text-sm transition-colors ${
            activeTab === 'templates'
              ? 'border-ink text-ink font-bold'
              : 'border-transparent text-ink-secondary hover:text-ink'
          }`}
        >
          Document Templates
        </button>
      </nav>

      {/* TAB 1: Company Profile & Tax */}
      {activeTab === 'company' && (
        <form onSubmit={handleSaveCompany} className="space-y-6">
          <Fieldset
            legend="Company Information"
            description="Official legal name and identity shown on business documents."
          >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <TextField
                label="Legal Company Name"
                required
                value={companyForm.legalName}
                onChange={(e) => setCompanyForm({ ...companyForm, legalName: e.target.value })}
              />
              <TextField
                label="Brand or Trade Name"
                value={companyForm.brandName}
                onChange={(e) => setCompanyForm({ ...companyForm, brandName: e.target.value })}
              />
            </div>
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label
                  htmlFor="businessType"
                  className="mb-1 block font-medium text-ink-secondary text-sm"
                >
                  Business Type
                </label>
                <select
                  id="businessType"
                  className="w-full border border-line bg-page px-3 py-2 text-ink text-sm"
                  value={companyForm.businessType}
                  onChange={(e) => setCompanyForm({ ...companyForm, businessType: e.target.value })}
                >
                  {BUSINESS_TYPES.map((bt) => (
                    <option key={bt} value={bt}>
                      {bt.replace(/_/g, ' ')}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor="industry"
                  className="mb-1 block font-medium text-ink-secondary text-sm"
                >
                  Industry
                </label>
                <select
                  id="industry"
                  className="w-full border border-line bg-page px-3 py-2 text-ink text-sm"
                  value={companyForm.industry}
                  onChange={(e) => setCompanyForm({ ...companyForm, industry: e.target.value })}
                >
                  {INDUSTRIES.map((ind) => (
                    <option key={ind} value={ind}>
                      {ind.replace(/_/g, ' ')}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor="companySize"
                  className="mb-1 block font-medium text-ink-secondary text-sm"
                >
                  Company Size
                </label>
                <select
                  id="companySize"
                  className="w-full border border-line bg-page px-3 py-2 text-ink text-sm"
                  value={companyForm.companySize}
                  onChange={(e) => setCompanyForm({ ...companyForm, companySize: e.target.value })}
                >
                  {COMPANY_SIZES.map((cs) => (
                    <option key={cs} value={cs}>
                      {cs.replace(/_/g, '-')} employees
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </Fieldset>

          <Fieldset
            legend="Tax & Registration Numbers"
            description="National Tax Number and Sales Tax Registration for Pakistan invoicing."
          >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <TextField
                label="NTN (National Tax Number)"
                placeholder="e.g. 1234567-8"
                value={companyForm.ntn}
                onChange={(e) => setCompanyForm({ ...companyForm, ntn: e.target.value })}
              />
              <TextField
                label="STRN (Sales Tax Reg No)"
                placeholder="e.g. 12-34-5678-901-23"
                value={companyForm.strn}
                onChange={(e) => setCompanyForm({ ...companyForm, strn: e.target.value })}
              />
              <TextField
                label="SECP / Reg Number"
                value={companyForm.registrationNumber}
                onChange={(e) =>
                  setCompanyForm({ ...companyForm, registrationNumber: e.target.value })
                }
              />
            </div>
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <TextField
                label="Standard Sales Tax Rate (%)"
                required
                type="number"
                step="0.01"
                min="0"
                max="100"
                value={companyForm.salesTaxRate}
                onChange={(e) => setCompanyForm({ ...companyForm, salesTaxRate: e.target.value })}
                help="Default 18% sales tax for FBR standard goods and services."
              />
              <TextField
                label="Withholding Tax Rate (%)"
                required
                type="number"
                step="0.01"
                min="0"
                max="100"
                value={companyForm.withholdingTaxRate}
                onChange={(e) =>
                  setCompanyForm({ ...companyForm, withholdingTaxRate: e.target.value })
                }
                help="Default withholding tax rate applied on invoices/payments."
              />
            </div>
          </Fieldset>

          <Fieldset
            legend="Address & Contact Details"
            description="Primary business address and contact information."
          >
            <TextField
              label="Head Office Address"
              required
              value={companyForm.headOfficeAddress}
              onChange={(e) =>
                setCompanyForm({ ...companyForm, headOfficeAddress: e.target.value })
              }
            />
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <TextField
                label="City"
                required
                value={companyForm.city}
                onChange={(e) => setCompanyForm({ ...companyForm, city: e.target.value })}
              />
              <TextField
                label="Country"
                required
                value={companyForm.country}
                onChange={(e) => setCompanyForm({ ...companyForm, country: e.target.value })}
              />
            </div>
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
              <TextField
                label="Contact Phone"
                placeholder="0300 1234567"
                value={companyForm.contactPhone}
                onChange={(e) => setCompanyForm({ ...companyForm, contactPhone: e.target.value })}
              />
              <TextField
                label="Contact Email"
                type="email"
                value={companyForm.contactEmail}
                onChange={(e) => setCompanyForm({ ...companyForm, contactEmail: e.target.value })}
              />
              <TextField
                label="Website"
                placeholder="https://example.com"
                value={companyForm.website}
                onChange={(e) => setCompanyForm({ ...companyForm, website: e.target.value })}
              />
            </div>
          </Fieldset>

          <Fieldset
            legend="Regional & Financial Year"
            description="Currency, fiscal year cycle, and date formatting."
          >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label
                  htmlFor="baseCurrency"
                  className="mb-1 block font-medium text-ink-secondary text-sm"
                >
                  Base Currency
                </label>
                <select
                  id="baseCurrency"
                  className="w-full border border-line bg-page px-3 py-2 text-ink text-sm"
                  value={companyForm.baseCurrency}
                  onChange={(e) => setCompanyForm({ ...companyForm, baseCurrency: e.target.value })}
                >
                  {CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor="fiscalYearStartMonth"
                  className="mb-1 block font-medium text-ink-secondary text-sm"
                >
                  Fiscal Year Starts In
                </label>
                <select
                  id="fiscalYearStartMonth"
                  className="w-full border border-line bg-page px-3 py-2 text-ink text-sm"
                  value={companyForm.fiscalYearStartMonth}
                  onChange={(e) =>
                    setCompanyForm({
                      ...companyForm,
                      fiscalYearStartMonth: Number(e.target.value),
                    })
                  }
                >
                  {MONTH_NAMES.map((m, idx) => (
                    <option key={m} value={idx + 1}>
                      {m} (Month {idx + 1})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor="dateFormat"
                  className="mb-1 block font-medium text-ink-secondary text-sm"
                >
                  Date Format
                </label>
                <select
                  id="dateFormat"
                  className="w-full border border-line bg-page px-3 py-2 text-ink text-sm"
                  value={companyForm.dateFormat}
                  onChange={(e) => setCompanyForm({ ...companyForm, dateFormat: e.target.value })}
                >
                  {DATE_FORMATS.map((df) => (
                    <option key={df} value={df}>
                      {df}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </Fieldset>

          <div className="flex justify-end gap-3 pt-2">
            <Button type="submit" variant="primary" disabled={saving}>
              {saving ? 'Saving…' : 'Save Company Settings'}
            </Button>
          </div>
        </form>
      )}

      {/* TAB 2: Document Numbers */}
      {activeTab === 'numbering' && (
        <form onSubmit={handleSaveNumbering} className="space-y-6">
          <Fieldset
            legend="Document Number Series"
            description="Customize document prefixes and numbering formats. Numbers restart automatically each fiscal year and remain strictly gap-free."
          >
            <div className="overflow-x-auto border border-line">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-line bg-page text-ink-secondary">
                  <tr>
                    <th className="p-3">Document Type</th>
                    <th className="p-3">Prefix</th>
                    <th className="p-3">Padding</th>
                    <th className="p-3">Example Format</th>
                    <th className="p-3">Next Number</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {numberSeries.map((s, idx) => {
                    const preview = formatDocumentNumber(
                      s.prefix || 'DOC',
                      Number(s.padding) || 4,
                      s.fiscalYear || new Date().getFullYear(),
                      s.nextNumber || 1,
                    );
                    return (
                      <tr key={s.docType} className="hover:bg-page">
                        <td className="p-3 font-medium">
                          {DOCUMENT_TYPE_LABELS[s.docType] || s.docType}
                        </td>
                        <td className="p-3">
                          <input
                            type="text"
                            maxLength={6}
                            className="w-24 border border-line bg-page px-2 py-1 font-mono uppercase text-sm"
                            value={s.prefix}
                            onChange={(e) => {
                              const updated = [...numberSeries];
                              updated[idx] = { ...updated[idx], prefix: e.target.value };
                              setNumberSeries(updated);
                            }}
                          />
                        </td>
                        <td className="p-3">
                          <select
                            className="border border-line bg-page px-2 py-1 text-sm"
                            value={s.padding}
                            onChange={(e) => {
                              const updated = [...numberSeries];
                              updated[idx] = {
                                ...updated[idx],
                                padding: Number(e.target.value),
                              };
                              setNumberSeries(updated);
                            }}
                          >
                            {[3, 4, 5, 6, 7, 8].map((p) => (
                              <option key={p} value={p}>
                                {p} digits
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="p-3 font-mono font-bold text-ink">{preview}</td>
                        <td className="p-3 text-ink-secondary">#{s.nextNumber ?? 1}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Fieldset>

          <div className="flex justify-end gap-3 pt-2">
            <Button type="submit" variant="primary" disabled={saving}>
              {saving ? 'Saving…' : 'Save Number Series'}
            </Button>
          </div>
        </form>
      )}

      {/* TAB 3: Appearance & Look (UI Config) */}
      {activeTab === 'appearance' && (
        <form onSubmit={handleSaveUiConfig} className="space-y-6">
          <Fieldset legend="Company dashboard">
            <WidgetFields
              value={uiConfigForm.dashboardWidgets}
              onChange={(dashboardWidgets) =>
                setUiConfigForm({ ...uiConfigForm, dashboardWidgets })
              }
            />
          </Fieldset>
          <RoleWidgetSettings />
          <Fieldset
            legend="Display & Layout Density"
            description="Set default text size and spacing for your team."
          >
            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
              <div>
                <label className="mb-2 block font-medium text-ink-secondary text-sm">
                  Text Size
                </label>
                <div className="space-y-2">
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="textSize"
                      value="normal"
                      checked={uiConfigForm.textSize === 'normal'}
                      onChange={() => setUiConfigForm({ ...uiConfigForm, textSize: 'normal' })}
                    />
                    <span>Normal (Standard 14px body font)</span>
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="textSize"
                      value="large"
                      checked={uiConfigForm.textSize === 'large'}
                      onChange={() => setUiConfigForm({ ...uiConfigForm, textSize: 'large' })}
                    />
                    <span>Large (Enhanced readability font)</span>
                  </label>
                </div>
              </div>

              <div>
                <label className="mb-2 block font-medium text-ink-secondary text-sm">
                  Layout Density
                </label>
                <div className="space-y-2">
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="density"
                      value="comfortable"
                      checked={uiConfigForm.density === 'comfortable'}
                      onChange={() => setUiConfigForm({ ...uiConfigForm, density: 'comfortable' })}
                    />
                    <span>Comfortable (Standard padding)</span>
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="density"
                      value="compact"
                      checked={uiConfigForm.density === 'compact'}
                      onChange={() => setUiConfigForm({ ...uiConfigForm, density: 'compact' })}
                    />
                    <span>Compact (High data density)</span>
                  </label>
                </div>
              </div>
            </div>
          </Fieldset>

          <Fieldset
            legend="Rename Key Words"
            description="Customize terminology to match your business vocabulary across menus and headers."
          >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <TextField
                label="Customer Term"
                placeholder="Customer"
                value={uiConfigForm.labels.customer}
                onChange={(e) =>
                  setUiConfigForm({
                    ...uiConfigForm,
                    labels: { ...uiConfigForm.labels, customer: e.target.value },
                  })
                }
                help="e.g. Client, Account, Customer"
              />
              <TextField
                label="Contact Term"
                placeholder="Contact"
                value={uiConfigForm.labels.contact}
                onChange={(e) =>
                  setUiConfigForm({
                    ...uiConfigForm,
                    labels: { ...uiConfigForm.labels, contact: e.target.value },
                  })
                }
                help="e.g. Person, Representative, Contact"
              />
              <TextField
                label="Deal Term"
                placeholder="Deal"
                value={uiConfigForm.labels.deal}
                onChange={(e) =>
                  setUiConfigForm({
                    ...uiConfigForm,
                    labels: { ...uiConfigForm.labels, deal: e.target.value },
                  })
                }
                help="e.g. Opportunity, Lead, Deal"
              />
              <TextField
                label="Quotation Term"
                placeholder="Quotation"
                value={uiConfigForm.labels.quotation}
                onChange={(e) =>
                  setUiConfigForm({
                    ...uiConfigForm,
                    labels: { ...uiConfigForm.labels, quotation: e.target.value },
                  })
                }
                help="e.g. Quote, Proposal, Quotation"
              />
              <TextField
                label="Sales Order Term"
                placeholder="Sales order"
                value={uiConfigForm.labels.salesOrder}
                onChange={(e) =>
                  setUiConfigForm({
                    ...uiConfigForm,
                    labels: { ...uiConfigForm.labels, salesOrder: e.target.value },
                  })
                }
                help="e.g. Order, Sales Order, Booking"
              />
              <TextField
                label="Vendor Term"
                placeholder="Vendor"
                value={uiConfigForm.labels.vendor}
                onChange={(e) =>
                  setUiConfigForm({
                    ...uiConfigForm,
                    labels: { ...uiConfigForm.labels, vendor: e.target.value },
                  })
                }
                help="e.g. Supplier, Partner, Vendor"
              />
            </div>
          </Fieldset>

          <div className="flex items-center justify-between pt-2">
            <Button
              type="button"
              variant="secondary"
              onClick={handleResetUiConfig}
              disabled={saving}
            >
              Reset to Default
            </Button>
            <Button type="submit" variant="primary" disabled={saving}>
              {saving ? 'Saving…' : 'Save Appearance Settings'}
            </Button>
          </div>
        </form>
      )}

      {/* TAB 4: Document Templates */}
      {activeTab === 'templates' && (
        <div className="space-y-6">
          {/* Sub-selector for document type */}
          <div className="flex flex-wrap gap-2 border-b border-line pb-4">
            {DOCUMENT_TYPES.map((dt) => (
              <button
                key={dt}
                type="button"
                onClick={() => {
                  clearMessages();
                  setSelectedDocType(dt);
                  loadTemplate(dt);
                }}
                className={`border px-3 py-1.5 font-medium text-sm transition-colors ${
                  selectedDocType === dt
                    ? 'border-ink bg-ink text-page font-bold'
                    : 'border-line bg-page text-ink hover:border-ink'
                }`}
              >
                {DOCUMENT_TYPE_LABELS[dt] || dt}
              </button>
            ))}
          </div>

          <form onSubmit={handleSaveTemplate} className="space-y-6">
            <Fieldset
              legend={`${DOCUMENT_TYPE_LABELS[selectedDocType] || 'Document'} Template`}
              description="Customize the printable header, notes, terms, bank details, and signature area."
            >
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <TextField
                  label="Document Title"
                  required
                  value={templateForm.headerTitle}
                  onChange={(e) =>
                    setTemplateForm({ ...templateForm, headerTitle: e.target.value })
                  }
                  help="Appears in large capital letters at the top right of the printed page."
                />
              </div>

              <div className="mt-4 flex flex-wrap gap-6">
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={templateForm.showLogo}
                    onChange={(e) =>
                      setTemplateForm({ ...templateForm, showLogo: e.target.checked })
                    }
                  />
                  <span>Show Company Logo on printed document</span>
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={templateForm.showCompanyTaxNumbers}
                    onChange={(e) =>
                      setTemplateForm({
                        ...templateForm,
                        showCompanyTaxNumbers: e.target.checked,
                      })
                    }
                  />
                  <span>Show NTN and STRN tax numbers in header</span>
                </label>
              </div>

              <div className="mt-4 space-y-4">
                <div>
                  <label
                    htmlFor="introNote"
                    className="mb-1 block font-medium text-ink-secondary text-sm"
                  >
                    Opening Note (Optional)
                  </label>
                  <textarea
                    id="introNote"
                    rows={2}
                    className="w-full border border-line bg-page p-2 text-ink text-sm"
                    placeholder="Short greeting or introductory remarks shown above the items table."
                    value={templateForm.introNote}
                    onChange={(e) =>
                      setTemplateForm({ ...templateForm, introNote: e.target.value })
                    }
                  />
                </div>

                <div>
                  <label
                    htmlFor="terms"
                    className="mb-1 block font-medium text-ink-secondary text-sm"
                  >
                    Terms & Conditions
                  </label>
                  <textarea
                    id="terms"
                    rows={4}
                    className="w-full border border-line bg-page p-2 text-ink text-sm"
                    placeholder="Delivery timeline, payment terms, validity, and warranty clauses."
                    value={templateForm.terms}
                    onChange={(e) => setTemplateForm({ ...templateForm, terms: e.target.value })}
                  />
                </div>

                {(selectedDocType === 'invoice' || selectedDocType === 'quotation') && (
                  <div>
                    <label
                      htmlFor="bankDetails"
                      className="mb-1 block font-medium text-ink-secondary text-sm"
                    >
                      Bank Details for Payment
                    </label>
                    <textarea
                      id="bankDetails"
                      rows={3}
                      className="w-full border border-line bg-page p-2 text-ink text-sm font-mono"
                      placeholder="Bank Name, Account Title, Account Number, IBAN."
                      value={templateForm.bankDetails}
                      onChange={(e) =>
                        setTemplateForm({ ...templateForm, bankDetails: e.target.value })
                      }
                    />
                  </div>
                )}

                <div>
                  <label
                    htmlFor="footerNote"
                    className="mb-1 block font-medium text-ink-secondary text-sm"
                  >
                    Footer Note
                  </label>
                  <textarea
                    id="footerNote"
                    rows={2}
                    className="w-full border border-line bg-page p-2 text-ink text-sm"
                    placeholder="e.g. Thank you for your business!"
                    value={templateForm.footerNote}
                    onChange={(e) =>
                      setTemplateForm({ ...templateForm, footerNote: e.target.value })
                    }
                  />
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <TextField
                    label="Signatory Name"
                    placeholder="Authorized Signatory"
                    value={templateForm.signatoryName}
                    onChange={(e) =>
                      setTemplateForm({ ...templateForm, signatoryName: e.target.value })
                    }
                  />
                  <TextField
                    label="Signatory Designation / Title"
                    placeholder="Managing Director / Finance Manager"
                    value={templateForm.signatoryTitle}
                    onChange={(e) =>
                      setTemplateForm({ ...templateForm, signatoryTitle: e.target.value })
                    }
                  />
                </div>
              </div>
            </Fieldset>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={handleResetTemplate}
                  disabled={saving}
                >
                  Reset to Default
                </Button>
                <Link
                  to={`/settings/documents/${selectedDocType}/preview`}
                  target="_blank"
                  className="border border-line bg-page px-4 py-2 font-medium text-ink text-sm no-underline hover:border-ink"
                >
                  Open Live Print Preview ↗
                </Link>
              </div>
              <Button type="submit" variant="primary" disabled={saving}>
                {saving ? 'Saving…' : 'Save Template'}
              </Button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
