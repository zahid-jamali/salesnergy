// @ts-check
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  BUSINESS_TYPES,
  COMPANY_SIZES,
  INDUSTRIES,
  PACKAGES,
  WIZARD_STEPS,
  getStepSchema,
} from '@salesnergy/shared';
import { Button, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';

export function OnboardingPage() {
  const { user, setUser, api } = useAuth();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [currentStep, setCurrentStep] = useState(1);
  const [maxCompletedStep, setMaxCompletedStep] = useState(0);
  /** @type {Record<number, any>} */
  const [stepsData, setStepsData] = useState({});
  const [globalError, setGlobalError] = useState('');
  const [globalSuccess, setGlobalSuccess] = useState('');
  const [stepErrors, setStepErrors] = useState(/** @type {Record<string, string>} */ ({}));

  // Fetch saved onboarding progress on load
  useEffect(() => {
    let active = true;
    api
      .getOnboardingProgress()
      .then((res) => {
        if (!active) return;
        setCurrentStep(res.currentStep || 1);
        setMaxCompletedStep(res.maxCompletedStep || 0);
        setStepsData(res.steps || {});
      })
      .catch((err) => {
        if (!active) return;
        setGlobalError(errorMessage(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api]);

  // If user already active, redirect to home
  useEffect(() => {
    if (user?.tenantStatus === 'active') {
      navigate('/', { replace: true });
    }
  }, [user, navigate]);

  // Form state for current step
  const currentStepDef = WIZARD_STEPS.find((s) => s.number === currentStep) || WIZARD_STEPS[0];
  const currentData = stepsData[currentStep] || {};

  function updateField(field, value) {
    setStepsData((prev) => ({
      ...prev,
      [currentStep]: {
        ...(prev[currentStep] || {}),
        [field]: value,
      },
    }));
    // Clear validation error for that field
    if (stepErrors[field]) {
      setStepErrors((prev) => {
        const copy = { ...prev };
        delete copy[field];
        return copy;
      });
    }
  }

  // Validate current step data
  function validateStep(stepNum, data) {
    try {
      const schema = getStepSchema(stepNum);
      const parsed = schema.parse(data);
      setStepErrors({});
      return { ok: true, data: parsed };
    } catch (err) {
      if (err?.issues) {
        const errors = {};
        for (const issue of err.issues) {
          const path = issue.path.join('.');
          errors[path] = issue.message;
        }
        setStepErrors(errors);
      } else {
        setGlobalError(errorMessage(err));
      }
      return { ok: false };
    }
  }

  // Save current step draft (without advancing)
  async function handleSaveDraft() {
    setGlobalError('');
    setGlobalSuccess('');
    setSaving(true);
    try {
      const dataToSave = stepsData[currentStep] || {};
      const res = await api.saveOnboardingStep(currentStep, dataToSave);
      setMaxCompletedStep(res.maxCompletedStep);
      setGlobalSuccess(`Step ${currentStep} progress saved.`);
    } catch (err) {
      setGlobalError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  // Save and continue to next step
  async function handleNext() {
    setGlobalError('');
    setGlobalSuccess('');
    const validation = validateStep(currentStep, stepsData[currentStep] || {});
    if (!validation.ok) {
      return;
    }

    setSaving(true);
    try {
      const res = await api.saveOnboardingStep(currentStep, validation.data);
      setMaxCompletedStep(res.maxCompletedStep);
      setStepsData((prev) => ({
        ...prev,
        [currentStep]: validation.data,
      }));
      if (currentStep < 10) {
        setCurrentStep(currentStep + 1);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } catch (err) {
      setGlobalError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  // Final activation step
  async function handleFinish() {
    setGlobalError('');
    setSaving(true);
    try {
      await api.finishOnboarding();
      const meRes = await api.me();
      if (meRes.user) {
        setUser(meRes.user);
      }
      navigate('/', { replace: true });
    } catch (err) {
      setGlobalError(errorMessage(err));
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="p-8 text-center" role="status">
        <p className="text-ink-secondary">Loading onboarding wizard…</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="border-b border-line pb-4">
        <PageHeader
          title="Company Setup Wizard"
          intro={`Complete all 10 steps to configure ${user?.companyName || 'your company'} on Salesnergy.`}
        />

        {/* Wizard step progress navigation */}
        <nav aria-label="Wizard Steps" className="mt-4 flex flex-wrap gap-1">
          {WIZARD_STEPS.map((step) => {
            const isCurrent = step.number === currentStep;
            const isCompleted = step.number <= maxCompletedStep;
            const canNavigate = step.number <= maxCompletedStep + 1;

            return (
              <button
                key={step.number}
                type="button"
                disabled={!canNavigate || saving}
                onClick={() => {
                  setGlobalError('');
                  setGlobalSuccess('');
                  setStepErrors({});
                  setCurrentStep(step.number);
                }}
                className={`px-3 py-1.5 text-xs font-bold border transition-colors ${
                  isCurrent
                    ? 'bg-ink text-white border-ink'
                    : isCompleted
                      ? 'bg-page text-ink border-ink hover:bg-line'
                      : 'bg-page text-ink-secondary border-line opacity-60 cursor-not-allowed'
                }`}
              >
                {step.number}. {step.title}
              </button>
            );
          })}
        </nav>
      </div>

      {globalError && <MessageBar kind="error">{globalError}</MessageBar>}
      {globalSuccess && <MessageBar kind="success">{globalSuccess}</MessageBar>}

      {/* Main step container */}
      <div className="border border-line p-6 bg-page">
        <div className="mb-6">
          <span className="text-xs uppercase tracking-wide text-ink-secondary font-bold">
            Step {currentStep} of 10
          </span>
          <h2 className="text-xl font-bold mt-1">{currentStepDef.title}</h2>
          <p className="text-sm text-ink-secondary mt-1">{currentStepDef.description}</p>
        </div>

        {/* Step-specific Form Content */}
        {currentStep === 1 && (
          <div className="space-y-4 max-w-xl">
            <TextField
              label="Legal Company Name"
              required
              value={currentData.legalName || ''}
              onChange={(e) => updateField('legalName', e.target.value)}
              error={stepErrors.legalName}
              helper="The registered name appearing on contracts and invoices."
            />
            <TextField
              label="Brand / Trading Name"
              value={currentData.brandName || ''}
              onChange={(e) => updateField('brandName', e.target.value)}
              helper="If different from legal name (e.g. Acme Tech)."
            />
            <div className="flex flex-col gap-1">
              <label htmlFor="businessType" className="font-bold text-sm">
                Business Type
              </label>
              <select
                id="businessType"
                className="min-h-[44px] border border-line bg-page px-2 text-base text-ink"
                value={currentData.businessType || 'Private Limited (Pvt Ltd)'}
                onChange={(e) => updateField('businessType', e.target.value)}
              >
                {BUSINESS_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="industry" className="font-bold text-sm">
                Industry
              </label>
              <select
                id="industry"
                className="min-h-[44px] border border-line bg-page px-2 text-base text-ink"
                value={currentData.industry || 'IT & System Integration'}
                onChange={(e) => updateField('industry', e.target.value)}
              >
                {INDUSTRIES.map((ind) => (
                  <option key={ind} value={ind}>
                    {ind}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="companySize" className="font-bold text-sm">
                Company Size (Employees)
              </label>
              <select
                id="companySize"
                className="min-h-[44px] border border-line bg-page px-2 text-base text-ink"
                value={currentData.companySize || '11-50'}
                onChange={(e) => updateField('companySize', e.target.value)}
              >
                {COMPANY_SIZES.map((s) => (
                  <option key={s} value={s}>
                    {s} employees
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <TextField
                label="NTN (National Tax Number)"
                value={currentData.ntn || ''}
                onChange={(e) => updateField('ntn', e.target.value)}
                helper="Optional for now. Can be added later."
              />
              <TextField
                label="STRN (Sales Tax Registration Number)"
                value={currentData.strn || ''}
                onChange={(e) => updateField('strn', e.target.value)}
                helper="Optional if not GST registered."
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <TextField
                label="SECP Registration Number"
                value={currentData.registrationNumber || ''}
                onChange={(e) => updateField('registrationNumber', e.target.value)}
              />
              <TextField
                label="Company Website"
                value={currentData.website || ''}
                onChange={(e) => updateField('website', e.target.value)}
                placeholder="https://example.com"
              />
            </div>
          </div>
        )}

        {currentStep === 2 && (
          <div className="space-y-4 max-w-xl">
            <TextField
              label="Head Office Address"
              required
              value={currentData.headOfficeAddress || ''}
              onChange={(e) => updateField('headOfficeAddress', e.target.value)}
              error={stepErrors.headOfficeAddress}
              helper="Street, building, suite or floor number."
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <TextField
                label="City"
                required
                value={currentData.city || 'Karachi'}
                onChange={(e) => updateField('city', e.target.value)}
                error={stepErrors.city}
              />
              <TextField
                label="Country"
                value={currentData.country || 'Pakistan'}
                disabled
                helper="Currently localized for Pakistan."
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <TextField
                label="Official Contact Phone"
                value={currentData.contactPhone || ''}
                onChange={(e) => updateField('contactPhone', e.target.value)}
                placeholder="e.g. 021-34567890"
              />
              <TextField
                label="Official Contact Email"
                value={currentData.contactEmail || ''}
                onChange={(e) => updateField('contactEmail', e.target.value)}
                error={stepErrors.contactEmail}
                placeholder="info@company.com"
              />
            </div>
            <TextField
              label="Billing Address (if different from head office)"
              value={currentData.billingAddress || ''}
              onChange={(e) => updateField('billingAddress', e.target.value)}
            />
            <TextField
              label="Shipping / Warehouse Address"
              value={currentData.shippingAddress || ''}
              onChange={(e) => updateField('shippingAddress', e.target.value)}
            />
          </div>
        )}

        {currentStep === 3 && (
          <div className="space-y-4 max-w-xl">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <TextField
                label="Base Currency"
                value={currentData.baseCurrency || 'PKR'}
                disabled
                helper="Primary accounting currency (PKR)."
              />
              <TextField
                label="Secondary / Extra Currencies"
                value={(currentData.extraCurrencies || ['USD']).join(', ')}
                onChange={(e) =>
                  updateField(
                    'extraCurrencies',
                    e.target.value
                      .split(',')
                      .map((c) => c.trim().toUpperCase())
                      .filter(Boolean),
                  )
                }
                helper="Comma-separated (e.g. USD, EUR, AED)."
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="flex flex-col gap-1">
                <label htmlFor="fiscalYear" className="font-bold text-sm">
                  Fiscal Year Start Month
                </label>
                <select
                  id="fiscalYear"
                  className="min-h-[44px] border border-line bg-page px-2 text-base text-ink"
                  value={currentData.fiscalYearStartMonth || 7}
                  onChange={(e) =>
                    updateField('fiscalYearStartMonth', parseInt(e.target.value, 10))
                  }
                >
                  <option value={7}>July (Pakistan Tax Standard)</option>
                  <option value={1}>January (Calendar Year)</option>
                </select>
              </div>
              <TextField
                label="Time Zone"
                value={currentData.timezone || 'Asia/Karachi'}
                disabled
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <TextField
                label="Default Sales Tax Rate (%)"
                type="number"
                value={currentData.salesTaxRate ?? 18}
                onChange={(e) => updateField('salesTaxRate', parseFloat(e.target.value) || 0)}
                helper="FBR standard general sales tax rate (18%)."
              />
              <TextField
                label="Default Withholding Tax Rate (%)"
                type="number"
                value={currentData.withholdingTaxRate ?? 4.5}
                onChange={(e) => updateField('withholdingTaxRate', parseFloat(e.target.value) || 0)}
                helper="Standard IT supplies / services WHT."
              />
            </div>
          </div>
        )}

        {currentStep === 4 && (
          <div className="space-y-4 max-w-xl">
            <TextField
              label="Company Name Display"
              value={currentData.companyNameDisplay || ''}
              onChange={(e) => updateField('companyNameDisplay', e.target.value)}
              helper="Header text displayed in company portal (defaults to Legal Name)."
            />
            <TextField
              label="Logo URL"
              value={currentData.logoUrl || ''}
              onChange={(e) => updateField('logoUrl', e.target.value)}
              placeholder="https://example.com/logo.png"
              helper="Optional link to your company logo image."
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="flex flex-col gap-1">
                <label htmlFor="textSize" className="font-bold text-sm">
                  Default Text Size
                </label>
                <select
                  id="textSize"
                  className="min-h-[44px] border border-line bg-page px-2 text-base text-ink"
                  value={currentData.textSize || 'normal'}
                  onChange={(e) => updateField('textSize', e.target.value)}
                >
                  <option value="normal">Normal (Standard)</option>
                  <option value="large">Large (High Readability)</option>
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="density" className="font-bold text-sm">
                  Display Density
                </label>
                <select
                  id="density"
                  className="min-h-[44px] border border-line bg-page px-2 text-base text-ink"
                  value={currentData.density || 'comfortable'}
                  onChange={(e) => updateField('density', e.target.value)}
                >
                  <option value="comfortable">Comfortable</option>
                  <option value="compact">Compact (More items per page)</option>
                </select>
              </div>
            </div>
          </div>
        )}

        {currentStep === 5 && (
          <div className="space-y-4 max-w-xl">
            <TextField
              label="Document Header Title"
              value={currentData.headerTitle || ''}
              onChange={(e) => updateField('headerTitle', e.target.value)}
              placeholder="e.g. SALESNERGY SYSTEMS & SOLUTIONS"
              helper="Appears at the top of quotation and invoice printouts."
            />
            <TextField
              label="Default Footer Note"
              value={currentData.footerNote || 'Thank you for your business!'}
              onChange={(e) => updateField('footerNote', e.target.value)}
            />
            <TextField
              label="Default Payment Terms"
              value={currentData.paymentTerms || 'Payment due within 15 days of invoice date.'}
              onChange={(e) => updateField('paymentTerms', e.target.value)}
            />
            <div className="flex flex-col gap-1">
              <label htmlFor="bankDetails" className="font-bold text-sm">
                Default Bank Account Details
              </label>
              <textarea
                id="bankDetails"
                rows={3}
                className="border border-line bg-page p-2 text-base text-ink"
                value={currentData.bankDetails || ''}
                onChange={(e) => updateField('bankDetails', e.target.value)}
                placeholder="Bank Name, Account Title, Account No., IBAN"
              />
            </div>
            <TextField
              label="Authorized Signatory Title"
              value={currentData.signatoryName || 'Authorized Signatory'}
              onChange={(e) => updateField('signatoryName', e.target.value)}
            />
          </div>
        )}

        {currentStep === 6 && (
          <div className="space-y-4 max-w-xl">
            <div className="flex flex-col gap-1">
              <label className="font-bold text-sm">CRM Pipeline Stages</label>
              <p className="text-xs text-ink-secondary mb-2">
                Standard sales stages for tracking deal progress from lead to close.
              </p>
              <div className="border border-line p-3 space-y-1">
                {(
                  currentData.pipelineStages || [
                    'Lead',
                    'Qualified',
                    'Quotation Sent',
                    'Negotiation',
                    'Won',
                    'Lost',
                  ]
                ).map((stage, idx) => (
                  <div key={idx} className="flex items-center gap-2 text-sm">
                    <span className="font-bold w-6">{idx + 1}.</span>
                    <span>{stage}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <TextField
                label="Default Quotation Validity (Days)"
                type="number"
                value={currentData.quotationValidityDays ?? 15}
                onChange={(e) =>
                  updateField('quotationValidityDays', parseInt(e.target.value, 10) || 15)
                }
                helper="Quotations expire after these days if not accepted."
              />
              <TextField
                label="Discount Approval Threshold (%)"
                type="number"
                value={currentData.discountApprovalThreshold ?? 10}
                onChange={(e) =>
                  updateField('discountApprovalThreshold', parseFloat(e.target.value) || 0)
                }
                helper="Discounts above this require manager approval."
              />
            </div>
          </div>
        )}

        {currentStep === 7 && (
          <div className="space-y-4 max-w-xl">
            <p className="text-sm text-ink-secondary">
              Select your organization hierarchy structure for deal visibility and approval flows.
            </p>
            <div className="space-y-3">
              {[
                {
                  id: 'standard',
                  title: 'Standard Tiered (Recommended for IT Resellers)',
                  desc: 'Owner / MD at top, Sales Managers oversee Sales Reps, Accounts oversees billing and payments.',
                },
                {
                  id: 'flat',
                  title: 'Flat Team',
                  desc: 'All team members see deals with equal peer access; owner retains master controls.',
                },
                {
                  id: 'enterprise',
                  title: 'Multi-Department Enterprise',
                  desc: 'Separate Sales, Engineering, Procurement, and Finance departments with departmental managers.',
                },
              ].map((template) => (
                <label
                  key={template.id}
                  className={`block border p-4 cursor-pointer transition-colors ${
                    (currentData.hierarchyTemplate || 'standard') === template.id
                      ? 'border-ink bg-line/20'
                      : 'border-line hover:border-ink/50'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <input
                      type="radio"
                      name="hierarchyTemplate"
                      value={template.id}
                      checked={(currentData.hierarchyTemplate || 'standard') === template.id}
                      onChange={(e) => updateField('hierarchyTemplate', e.target.value)}
                      className="mt-1"
                    />
                    <div>
                      <strong className="block text-ink">{template.title}</strong>
                      <span className="text-xs text-ink-secondary">{template.desc}</span>
                    </div>
                  </div>
                </label>
              ))}
            </div>
          </div>
        )}

        {currentStep === 8 && (
          <div className="space-y-4 max-w-xl">
            <p className="text-sm text-ink-secondary">
              Invite your team members now or skip this step and invite them later from Settings.
            </p>
            {/* Simple User Invite Table */}
            <div className="border border-line p-3 space-y-3">
              {(currentData.invites || []).length === 0 ? (
                <p className="text-sm text-ink-secondary italic">
                  No teammates added yet. Click &quot;Add Team Member&quot; to invite someone.
                </p>
              ) : (
                <div className="space-y-2">
                  {currentData.invites.map((inv, idx) => (
                    <div key={idx} className="flex items-center gap-2 border-b border-line pb-2">
                      <span className="text-sm font-bold w-6">{idx + 1}.</span>
                      <span className="text-sm flex-1">{inv.email}</span>
                      <span className="text-xs uppercase bg-line px-2 py-0.5">{inv.role}</span>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          const updated = currentData.invites.filter((_, i) => i !== idx);
                          updateField('invites', updated);
                        }}
                      >
                        Remove
                      </Button>
                    </div>
                  ))}
                </div>
              )}
              {/* Form to add an invite */}
              <div className="pt-2 border-t border-line flex flex-wrap gap-2 items-end">
                <div className="flex-1 min-w-[200px]">
                  <TextField
                    label="Teammate Email"
                    id="newInviteEmail"
                    placeholder="colleague@company.com"
                  />
                </div>
                <div className="flex flex-col gap-1 min-w-[140px]">
                  <label htmlFor="newInviteRole" className="font-bold text-sm">
                    Role
                  </label>
                  <select
                    id="newInviteRole"
                    className="min-h-[44px] border border-line bg-page px-2 text-base text-ink"
                  >
                    <option value="sales_manager">Sales Manager</option>
                    <option value="sales_executive">Sales Executive</option>
                    <option value="finance_manager">Finance Manager</option>
                    <option value="operations_manager">Operations Manager</option>
                  </select>
                </div>
                <Button
                  variant="secondary"
                  onClick={() => {
                    const emailInput = /** @type {HTMLInputElement | null} */ (
                      document.getElementById('newInviteEmail')
                    );
                    const roleInput = /** @type {HTMLSelectElement | null} */ (
                      document.getElementById('newInviteRole')
                    );
                    if (emailInput && emailInput.value.trim()) {
                      const newInvite = {
                        email: emailInput.value.trim(),
                        role: roleInput?.value || 'sales_executive',
                      };
                      updateField('invites', [...(currentData.invites || []), newInvite]);
                      emailInput.value = '';
                    }
                  }}
                >
                  Add
                </Button>
              </div>
            </div>
          </div>
        )}

        {currentStep === 9 && (
          <div className="space-y-6 max-w-2xl">
            <div>
              <div className="flex items-center gap-4 mb-4">
                <label className="font-bold text-sm">Billing Cycle:</label>
                <div className="flex gap-4">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="billingCycle"
                      value="monthly"
                      checked={(currentData.billingCycle || 'monthly') === 'monthly'}
                      onChange={(e) => updateField('billingCycle', e.target.value)}
                    />
                    <span className="text-sm">Monthly</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="billingCycle"
                      value="yearly"
                      checked={(currentData.billingCycle || 'monthly') === 'yearly'}
                      onChange={(e) => updateField('billingCycle', e.target.value)}
                    />
                    <span className="text-sm">Yearly (Save 15%)</span>
                  </label>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {PACKAGES.map((pkg) => {
                  const isSelected = (currentData.packageCode || 'free') === pkg.code;
                  return (
                    <div
                      key={pkg.code}
                      onClick={() => updateField('packageCode', pkg.code)}
                      className={`border p-4 cursor-pointer flex flex-col justify-between transition-colors ${
                        isSelected
                          ? 'border-2 border-ink bg-line/10'
                          : 'border-line hover:border-ink/50'
                      }`}
                    >
                      <div>
                        <div className="flex justify-between items-center mb-1">
                          <strong className="text-base text-ink">{pkg.name}</strong>
                          <span className="font-bold text-sm">
                            {pkg.price === 0 ? 'Free' : `PKR ${pkg.price.toLocaleString()}/mo`}
                          </span>
                        </div>
                        <p className="text-xs text-ink-secondary mb-3">{pkg.description}</p>
                        <ul className="text-xs space-y-1 text-ink-secondary mb-4 list-disc list-inside">
                          {pkg.features.map((f, i) => (
                            <li key={i}>{f}</li>
                          ))}
                        </ul>
                      </div>
                      <div className="text-xs font-bold pt-2 border-t border-line text-ink">
                        {pkg.seats} User Seats Included
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {currentStep === 10 && (
          <div className="space-y-6 max-w-2xl">
            <MessageBar kind="info">
              Review your configuration below. You can click &quot;Edit&quot; on any section to make
              changes before activating your company workspace.
            </MessageBar>

            <div className="space-y-4">
              {/* Step 1 Review */}
              <div className="border border-line p-4 flex justify-between items-start">
                <div>
                  <h3 className="font-bold text-sm">1. Company Basics</h3>
                  <p className="text-sm text-ink-secondary mt-1">
                    <strong>Legal Name:</strong> {stepsData[1]?.legalName || 'Not entered'}
                    <br />
                    <strong>Business Type:</strong>{' '}
                    {stepsData[1]?.businessType || 'Private Limited'}
                    <br />
                    <strong>Industry:</strong> {stepsData[1]?.industry || 'IT & System Integration'}
                  </p>
                </div>
                <Button variant="secondary" size="sm" onClick={() => setCurrentStep(1)}>
                  Edit
                </Button>
              </div>

              {/* Step 2 Review */}
              <div className="border border-line p-4 flex justify-between items-start">
                <div>
                  <h3 className="font-bold text-sm">2. Contact & Addresses</h3>
                  <p className="text-sm text-ink-secondary mt-1">
                    <strong>Head Office:</strong> {stepsData[2]?.headOfficeAddress || 'Not entered'}
                    <br />
                    <strong>City:</strong> {stepsData[2]?.city || 'Karachi'}, Pakistan
                  </p>
                </div>
                <Button variant="secondary" size="sm" onClick={() => setCurrentStep(2)}>
                  Edit
                </Button>
              </div>

              {/* Step 3 Review */}
              <div className="border border-line p-4 flex justify-between items-start">
                <div>
                  <h3 className="font-bold text-sm">3. Regional & Tax</h3>
                  <p className="text-sm text-ink-secondary mt-1">
                    <strong>Currency:</strong> {stepsData[3]?.baseCurrency || 'PKR'} (Extra:{' '}
                    {(stepsData[3]?.extraCurrencies || ['USD']).join(', ')})
                    <br />
                    <strong>GST / Sales Tax:</strong> {stepsData[3]?.salesTaxRate ?? 18}%
                  </p>
                </div>
                <Button variant="secondary" size="sm" onClick={() => setCurrentStep(3)}>
                  Edit
                </Button>
              </div>

              {/* Step 4-6 Review summary */}
              <div className="border border-line p-4 flex justify-between items-start">
                <div>
                  <h3 className="font-bold text-sm">4-6. Branding & CRM Rules</h3>
                  <p className="text-sm text-ink-secondary mt-1">
                    <strong>Document Header:</strong>{' '}
                    {stepsData[5]?.headerTitle || stepsData[1]?.legalName || 'Standard'}
                    <br />
                    <strong>Quotation Validity:</strong> {stepsData[6]?.quotationValidityDays ?? 15}{' '}
                    days
                  </p>
                </div>
                <Button variant="secondary" size="sm" onClick={() => setCurrentStep(6)}>
                  Edit
                </Button>
              </div>

              {/* Step 9 Review */}
              <div className="border border-line p-4 flex justify-between items-start">
                <div>
                  <h3 className="font-bold text-sm">9. Selected Package</h3>
                  <p className="text-sm text-ink-secondary mt-1">
                    <strong>Plan:</strong>{' '}
                    {PACKAGES.find((p) => p.code === (stepsData[9]?.packageCode || 'free'))?.name ||
                      'Free Forever'}
                    <br />
                    <strong>Billing Cycle:</strong> {stepsData[9]?.billingCycle || 'monthly'}
                  </p>
                </div>
                <Button variant="secondary" size="sm" onClick={() => setCurrentStep(9)}>
                  Edit
                </Button>
              </div>
            </div>

            <div className="border-t border-line pt-4 space-y-4">
              <label className="flex items-start gap-2 cursor-pointer">
                <input type="checkbox" id="confirmReview" defaultChecked className="mt-1" />
                <span className="text-sm text-ink font-bold">
                  I confirm that the details provided are accurate and authorize initializing our
                  company environment on Salesnergy.
                </span>
              </label>

              <div className="pt-2">
                <Button
                  variant="primary"
                  size="lg"
                  disabled={saving}
                  onClick={handleFinish}
                  className="w-full sm:w-auto"
                >
                  {saving ? 'Activating Company…' : 'Finish Setup & Activate Company'}
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Step Navigation Controls (Steps 1-9) */}
        {currentStep < 10 && (
          <div className="mt-8 pt-4 border-t border-line flex flex-wrap justify-between items-center gap-4">
            <Button
              variant="secondary"
              disabled={currentStep === 1 || saving}
              onClick={() => {
                setGlobalError('');
                setGlobalSuccess('');
                setStepErrors({});
                setCurrentStep(currentStep - 1);
              }}
            >
              Previous
            </Button>
            <div className="flex gap-2">
              <Button variant="secondary" disabled={saving} onClick={handleSaveDraft}>
                {saving ? 'Saving…' : 'Save Draft'}
              </Button>
              <Button variant="primary" disabled={saving} onClick={handleNext}>
                Save & Continue
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
