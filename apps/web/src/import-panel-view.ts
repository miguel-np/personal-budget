import { accountCurrency, accountNativeCurrency } from './movement-api.js';
import { ofxCurrencyState } from './movement-csv.js';
import type { OfxParseResult } from './ofx-import.js';
import type { FileFormat } from './ImportPanelParts.js';
import type { MovementAccount } from './movement-types.js';

interface ViewInput {
  openAccounts: readonly MovementAccount[];
  accountId: string;
  fileFormat: FileFormat | null;
  ofxParsed: OfxParseResult | null;
  csvRows: readonly string[][];
  busy: boolean;
  ofxAcknowledged: boolean;
  ofxRejectedAcknowledged: boolean;
}
function isPreviewBlocked(input: {
  busy: boolean;
  csvHasSource: boolean;
  accountId: string;
  openAccountCount: number;
  currencyMismatch: boolean;
  currencyNeedsAcknowledgement: boolean;
  currencyAcknowledged: boolean;
  rejectedOfxRows: number;
  rejectedRowsAcknowledged: boolean;
}): boolean {
  return input.busy || !input.csvHasSource || !input.accountId || input.openAccountCount === 0 ||
    input.currencyMismatch || (input.currencyNeedsAcknowledgement && !input.currencyAcknowledged) ||
    Boolean(input.rejectedOfxRows && !input.rejectedRowsAcknowledged);
}

export function deriveView(input: ViewInput) {
  const { openAccounts, accountId, fileFormat, ofxParsed, csvRows, busy, ofxAcknowledged, ofxRejectedAcknowledged } = input;
  const selectedAccount = openAccounts.find((account) => account.id === accountId);
  const selectedNativeCurrency = accountNativeCurrency(selectedAccount);
  const isOfx = fileFormat === 'ofx' && ofxParsed !== null;
  const currencyState = isOfx ? ofxCurrencyState(ofxParsed, selectedNativeCurrency) : 'ok';
  const ofxCurrencyMismatch = currencyState === 'mismatch';
  const ofxNeedsAcknowledgement = currencyState === 'unverified';
  const importCurrency = (fileFormat === 'ofx'
    ? selectedNativeCurrency || ofxParsed?.currencyCode
    : accountCurrency(selectedAccount)) || 'XXX';
  const csvHasSource = (fileFormat === 'csv' && csvRows.length > 0) || (fileFormat === 'ofx' && (ofxParsed?.records.length ?? 0) > 0);
  const previewBlocked = isPreviewBlocked({
    busy,
    csvHasSource,
    accountId,
    openAccountCount: openAccounts.length,
    currencyMismatch: ofxCurrencyMismatch,
    currencyNeedsAcknowledgement: ofxNeedsAcknowledgement,
    currencyAcknowledged: ofxAcknowledged,
    rejectedOfxRows: ofxParsed?.rejected.length ?? 0,
    rejectedRowsAcknowledged: ofxRejectedAcknowledged,
  });
  return { selectedAccount, selectedNativeCurrency, isOfx, ofxCurrencyMismatch, ofxNeedsAcknowledgement, importCurrency, previewBlocked };
}
