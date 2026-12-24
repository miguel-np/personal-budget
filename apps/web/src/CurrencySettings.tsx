import { DateField } from './DateField.js';
import { localToday, spendingReturnHref, spendingReturnMonth } from './assistant-spending.js';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { formatAccountBalance } from './finance-format.js';

export interface CurrencyRate {
  fromCurrency: string;
  toCurrency: string;
  rate: string;
  effectiveDate: string;
  source: string;
}
export interface CurrencyPreferences {
  displayCurrency: string;
  accountCurrencyOverrides: Record<string, string>;
  exchangeRates: CurrencyRate[];
  budgetCurrency?: string;
}
interface CurrencyAccount {
  id: string;
  name: string;
  closed: boolean;
  offBudget: boolean;
  currentBalanceMinor: number | null;
  nativeCurrencyCode?: string | null;
  currencyCode?: string | null;
  displayBalanceMinor?: number | null;
  displayCurrency?: string;
  balanceConversion?: { warning?: string };
}
type RateDraft = CurrencyRate & { key: number };
interface CurrencyDraft {
  displayCurrency: string;
  accountCurrencyOverrides: Record<string, string>;
  rates: RateDraft[];
}
const isoCode = /^[A-Z]{3}$/u;
const currencyErrorId = 'currency-preferences-error';
const currencyInputId = 'currency-display-code';
const accountCurrencyId = (id: string) => 'currency-account-' + encodeURIComponent(id);
const rateFieldId = (key: number, field: keyof CurrencyRate) => field === 'fromCurrency'
  ? 'currency-rate-start-' + key : 'currency-rate-' + key + '-' + field;

class CurrencyFieldError extends Error {
  readonly fieldId: string;

  constructor(fieldId: string, message: string) {
    super(message);
    this.fieldId = fieldId;
  }
}

function currencyFieldProps(id: string, invalidField: string | undefined) {
  return { id, 'aria-invalid': id === invalidField || undefined, 'aria-describedby': id === invalidField ? currencyErrorId : undefined };
}

function draftFrom(value: CurrencyPreferences): CurrencyDraft {
  return {
    displayCurrency: value.displayCurrency,
    accountCurrencyOverrides: { ...value.accountCurrencyOverrides },
    rates: value.exchangeRates.map((rate, index) => ({ ...rate, key: index })),
  };
}

function parseRates(rates: readonly RateDraft[]): CurrencyRate[] {
  const identities = new Set<string>();
  return rates.map((entry, index) => {
    const rate: CurrencyRate = {
      fromCurrency: entry.fromCurrency, toCurrency: entry.toCurrency,
      rate: entry.rate.trim().replace(',', '.'), effectiveDate: entry.effectiveDate, source: entry.source.trim(),
    };
    const label = 'Tasa ' + (index + 1) + ': ';
    if (!isoCode.test(rate.fromCurrency) || !isoCode.test(rate.toCurrency) || rate.fromCurrency === rate.toCurrency) {
      const field = !isoCode.test(rate.fromCurrency) ? 'fromCurrency' : 'toCurrency';
      throw new CurrencyFieldError(rateFieldId(entry.key, field), label + 'indica dos divisas distintas de tres letras.');
    }
    if (!/^(?:0|[1-9]\d{0,8})(?:\.\d{1,12})?$/u.test(rate.rate) || Number(rate.rate) <= 0) {
      throw new CurrencyFieldError(rateFieldId(entry.key, 'rate'), label + 'introduce una tasa positiva sin separadores de miles.');
    }
    if (!rate.effectiveDate || !rate.source) {
      const field = !rate.effectiveDate ? 'effectiveDate' : 'source';
      throw new CurrencyFieldError(rateFieldId(entry.key, field), label + 'indica cuándo se aplica y la fuente.');
    }
    const identity = [rate.fromCurrency, rate.toCurrency, rate.effectiveDate].join('|');
    if (identities.has(identity)) throw new CurrencyFieldError(rateFieldId(entry.key, 'effectiveDate'), label + 'ya hay una tasa con esas divisas y fecha.');
    identities.add(identity);
    return rate;
  });
}

function RateEditor({ rate, index, invalidField, onChange, onRemove }: {
  rate: RateDraft;
  index: number;
  invalidField: string | undefined;
  onChange: (field: keyof CurrencyRate, value: string) => void;
  onRemove: () => void;
}) {
  return (
    <fieldset className="currency-rate-editor">
      <legend>Tasa {index + 1}</legend>
      <div className="currency-rate-fields">
        <label className="field-label">Origen<input {...currencyFieldProps(rateFieldId(rate.key, 'fromCurrency'), invalidField)} maxLength={3} value={rate.fromCurrency} onChange={(event) => onChange('fromCurrency', event.currentTarget.value.toUpperCase())} /></label>
        <label className="field-label">Destino<input {...currencyFieldProps(rateFieldId(rate.key, 'toCurrency'), invalidField)} maxLength={3} value={rate.toCurrency} onChange={(event) => onChange('toCurrency', event.currentTarget.value.toUpperCase())} /></label>
        <label className="field-label">Tasa<input {...currencyFieldProps(rateFieldId(rate.key, 'rate'), invalidField)} inputMode="decimal" value={rate.rate} onChange={(event) => onChange('rate', event.currentTarget.value)} /></label>
        <label className="field-label">Aplicable desde<DateField {...currencyFieldProps(rateFieldId(rate.key, 'effectiveDate'), invalidField)} type="date" value={rate.effectiveDate} onValueChange={next => onChange('effectiveDate', next)} /></label>
        <label className="field-label">Fuente<input {...currencyFieldProps(rateFieldId(rate.key, 'source'), invalidField)} maxLength={100} value={rate.source} onChange={(event) => onChange('source', event.currentTarget.value)} /></label>
      </div>
      <button className="button secondary" type="button" aria-label={'Eliminar tasa ' + (index + 1)} onClick={onRemove}>Eliminar tasa</button>
    </fieldset>
  );
}

function AccountCurrencies({ accounts, overrides, invalidField, onChange }: {
  accounts: readonly CurrencyAccount[];
  overrides: Record<string, string>;
  invalidField: string | undefined;
  onChange: (accountId: string, value: string) => void;
}) {
  const active = accounts.filter((account) => !account.closed);
  return (
    <details className="settings-disclosure">
      <summary>Divisa nativa por cuenta</summary>
      <p className="setting-hint">Puedes indicar la divisa de las cuentas sin moneda registrada. Déjala vacía si no la conoces.</p>
      {active.length ? active.map((account) => (
        <div className="currency-account-line" key={account.id}>
          <div><strong>{account.name}</strong><p className="setting-hint">{account.nativeCurrencyCode ? 'Registrada en la cuenta' : 'Sin moneda registrada'}</p></div>
          {account.nativeCurrencyCode ? <strong>{account.nativeCurrencyCode}</strong> : (
            <label className="field-label">
              <span className="sr-only">Divisa nativa de {account.name}</span>
              <input {...currencyFieldProps(accountCurrencyId(account.id), invalidField)} value={overrides[account.id] ?? ''} placeholder="Desconocida" maxLength={3}
                onChange={(event) => onChange(account.id, event.currentTarget.value.toUpperCase())} />
            </label>
          )}
        </div>
      )) : <p className="setting-hint">No hay cuentas abiertas para ajustar.</p>}
    </details>
  );
}

function CurrencyBalances({ accounts, currency }: { accounts: readonly CurrencyAccount[]; currency: string }) {
  return (
    <details className="panel settings-panel settings-disclosure currency-balances">
      <summary>Saldo original y saldo convertido</summary>
      {accounts.length ? accounts.map((account) => (
        <div className="currency-account-line" key={account.id}>
          <div><strong>{account.name}{account.closed ? ' · Cerrada' : ''}{account.offBudget ? ' · Fuera de presupuesto' : ''}</strong>
            <p className="setting-hint">{account.balanceConversion?.warning ?? 'La conversión usa la tasa más reciente aplicable.'}</p></div>
          <strong>{formatAccountBalance(account.currentBalanceMinor, account.displayBalanceMinor, account.displayCurrency ?? currency, account.currencyCode)}</strong>
        </div>
      )) : <p className="setting-hint">No hay cuentas para mostrar.</p>}
    </details>
  );
}

function currencyPayload(draft: CurrencyDraft) {
  if (!isoCode.test(draft.displayCurrency)) {
    throw new CurrencyFieldError(currencyInputId, 'Indica la divisa de análisis con un código de tres letras, como EUR.');
  }
  const invalidOverride = Object.entries(draft.accountCurrencyOverrides).find(([, value]) => !isoCode.test(value));
  if (invalidOverride) {
    throw new CurrencyFieldError(accountCurrencyId(invalidOverride[0]), 'Las divisas por cuenta deben tener tres letras. Si no conoces una, déjala vacía.');
  }
  return {
    displayCurrency: draft.displayCurrency, accountCurrencyOverrides: draft.accountCurrencyOverrides,
    exchangeRates: parseRates(draft.rates),
  };
}

export function CurrencySettings({ preferences, accounts, saving, blocked, onSaving, onSaved }: {
  preferences: CurrencyPreferences;
  accounts: readonly CurrencyAccount[];
  saving: boolean;
  blocked: boolean;
  onSaving: (value: boolean) => void;
  onSaved: (result: CurrencyPreferences) => Promise<void>;
}) {
  const [draft, setDraft] = useState(() => draftFrom(preferences));
  const [error, setError] = useState<{ message: string; fieldId?: string } | null>(null);
  const [notice, setNotice] = useState<{ forPreferences: CurrencyPreferences; text: string } | null>(null);
  const nextId = useRef(preferences.exchangeRates.length);
  const addButton = useRef<HTMLButtonElement>(null);
  const currencyInput = useRef<HTMLInputElement>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftFrom(preferences));

  const currencyHeading = useRef<HTMLHeadingElement>(null);
  const spendingMonth = spendingReturnMonth(window.location.search, localToday());
  useEffect(() => {
    if (window.location.hash === '#settings-currency' && document.activeElement === document.body) {
      currencyHeading.current?.focus();
    }
  }, []);

  useEffect(() => {
    nextId.current = preferences.exchangeRates.length;
    setDraft(draftFrom(preferences));
    setError(null);
  }, [preferences]);

  useLayoutEffect(() => {
    if (!error?.fieldId) return;
    const field = document.getElementById(error.fieldId);
    if (!field) return;
    const disclosure = field.closest('details');
    if (disclosure) disclosure.open = true;
    field.focus();
  }, [error]);

  function clearFieldError(fieldId: string) {
    setError((current) => current?.fieldId === fieldId ? null : current);
  }

  function updateCurrency(accountId: string, value: string) {
    clearFieldError(accountCurrencyId(accountId));
    setDraft((previous) => {
      const updated = { ...previous.accountCurrencyOverrides };
      if (value) updated[accountId] = value;
      else delete updated[accountId];
      return { ...previous, accountCurrencyOverrides: updated };
    });
  }

  function addRate() {
    const key = nextId.current++;
    const effectiveDate = new Date().toISOString().slice(0, 10);
    setDraft((previous) => ({
      ...previous,
      rates: [...previous.rates, { key, fromCurrency: '', toCurrency: previous.displayCurrency, rate: '', effectiveDate, source: 'manual' }],
    }));
    requestAnimationFrame(() => document.getElementById('currency-rate-start-' + key)?.focus());
  }

  function discard() {
    setDraft(draftFrom(preferences));
    nextId.current = preferences.exchangeRates.length;
    setError(null); setNotice(null);
    currencyInput.current?.focus();
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dirty || saving || blocked) return;
    setError(null); setNotice(null);
    let payload: ReturnType<typeof currencyPayload>;
    try {
      payload = currencyPayload(draft);
    } catch (caught) {
      setError(caught instanceof CurrencyFieldError
        ? { message: caught.message, fieldId: caught.fieldId }
        : { message: 'No se pudieron validar las preferencias monetarias.' });
      return;
    }
    onSaving(true);
    try {
      const response = await fetch('/api/v1/preferences/currency', {
        method: 'PUT', headers: { 'content-type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(payload),
      });
      const result = await response.json() as { data?: CurrencyPreferences; error?: { message?: string } };
      if (!response.ok || !result.data) throw new Error(result.error?.message ?? 'No se pudieron guardar las preferencias monetarias.');
      const saved = result.data;
      const updated = await onSaved(saved).then(() => true, () => false);
      setNotice({ forPreferences: saved, text: updated
        ? 'Preferencias monetarias guardadas localmente.'
        : 'Preferencias monetarias guardadas localmente. Los saldos no se han actualizado; vuelve a cargar la página.' });
    } catch (caught) {
      setError({ message: caught instanceof Error ? caught.message : 'No se pudieron guardar las preferencias monetarias.' });
    } finally { onSaving(false); }
  }

  return <>
    <article className="panel settings-panel currency-settings">
      <h3 id="settings-currency" ref={currencyHeading} tabIndex={-1}>Divisa de análisis y conversiones</h3>
      <p className="setting-hint">La divisa de análisis cambia cómo se calculan y se muestran los totales. Los importes originales se conservan. Si no se conoce la divisa de origen o falta una tasa, el importe no se suma.</p>
      {spendingMonth ? <p><a className="button secondary" href={spendingReturnHref('assistant', spendingMonth)}>Volver a comparar gasto</a></p> : null}
      <form onSubmit={(event) => { void save(event); }} noValidate>
        <fieldset className="settings-fields" disabled={saving || blocked}>
          <legend className="sr-only">Preferencias de divisa</legend>
          <label className="field-label">Divisa de análisis (código ISO de 3 letras)
            <input ref={currencyInput} {...currencyFieldProps(currencyInputId, error?.fieldId)} value={draft.displayCurrency} maxLength={3} autoCapitalize="characters" onChange={(event) => {
              const displayCurrency = event.currentTarget.value.toUpperCase();
              clearFieldError(currencyInputId);
              setDraft((previous) => ({ ...previous, displayCurrency }));
            }} />
          </label>
          <AccountCurrencies accounts={accounts} overrides={draft.accountCurrencyOverrides} invalidField={error?.fieldId} onChange={updateCurrency} />
          <details className="settings-disclosure">
            <summary>Tipos de cambio manuales ({draft.rates.length})</summary>
            <p className="setting-hint">Indica cuántas unidades de destino equivalen a 1 de origen. Por ejemplo, 0,92 EUR por 1 USD. La tasa se aplica desde la fecha indicada.</p>
            {draft.rates.map((rate, index) => (
              <RateEditor key={rate.key} rate={rate} index={index} invalidField={error?.fieldId} onChange={(field, value) => {
                clearFieldError(rateFieldId(rate.key, field));
                setDraft((previous) => ({ ...previous, rates: previous.rates.map((entry) => entry.key === rate.key ? { ...entry, [field]: value } : entry) }));
              }} onRemove={() => {
                setError((current) => current?.fieldId && (Object.keys(rate) as (keyof RateDraft)[])
                  .some((field) => field !== 'key' && rateFieldId(rate.key, field) === current.fieldId) ? null : current);
                setDraft((previous) => ({ ...previous, rates: previous.rates.filter((entry) => entry.key !== rate.key) }));
                addButton.current?.focus();
              }} />
            ))}
            <button type="button" className="button secondary" ref={addButton} onClick={addRate}>Añadir tasa</button>
          </details>
          <div className="button-row">
            <button className="button primary" type="submit" disabled={!dirty}>{saving ? 'Guardando…' : 'Guardar preferencias'}</button>
            {dirty ? <button className="button secondary" type="button" onClick={discard}>Descartar cambios de divisa</button> : null}
          </div>
        </fieldset>
      </form>
      {error ? <p id={currencyErrorId} role="alert" className="form-alert error">{error.message}</p> : null}
      {notice?.forPreferences === preferences && !dirty ? <p role="status" className="form-alert success">{notice.text}</p> : null}
    </article>
    <CurrencyBalances accounts={accounts} currency={preferences.displayCurrency} />
  </>;
}
