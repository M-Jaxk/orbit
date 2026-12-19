import type { Address } from 'viem';
import { getElement } from '../../shared/dom.ts';
import { initializeWalletUi } from '../../shared/wallet-ui.ts';
import {
  formatSwapAmount,
  getExplorerAddressUrl,
  getExplorerTransactionUrl,
  getSepoliaSwapReceiptDetails,
  getSwapErrorMessage,
} from '../swap/onchain-swap.service.ts';
import {
  getSwapHistory,
  updateSwapHistory,
  type SwapHistoryEntry,
} from './history.service.ts';

export function initializeTransactionsController(): void {
  const list = getElement<HTMLTableSectionElement>('#transactions-list');
  const status = getElement<HTMLElement>('#transactions-status');
  const emptyMessage = getElement<HTMLElement>('#transactions-empty');
  const refreshButton = getElement<HTMLButtonElement>('#refresh-transactions');
  refreshButton.disabled = true;
  let account: Address | null = null;
  let requestSequence = 0;
  let refreshing = false;

  function renderEntries(entries: SwapHistoryEntry[]): void {
    list.replaceChildren();
    emptyMessage.hidden = entries.length !== 0;

    for (const entry of entries) {
      const row = document.createElement('tr');

      const statusCell = document.createElement('td');
      const statusLabel = document.createElement('span');
      statusLabel.className = `transaction-status transaction-status-${entry.status}`;
      statusLabel.textContent = entry.status;
      statusCell.append(statusLabel);

      const fromCell = document.createElement('td');
      fromCell.append(createAddressLink(entry.account));

      const recipientCell = document.createElement('td');
      recipientCell.append(createAddressLink(entry.recipient));

      const amountCell = document.createElement('td');
      const outputAmount = entry.actualAmountOut ?? entry.amountOutEstimate;
      amountCell.textContent =
        `${formatSwapAmount(BigInt(entry.amountIn), entry.paySymbol)} ${entry.paySymbol} → ${formatSwapAmount(BigInt(outputAmount), entry.receiveSymbol)} ${entry.receiveSymbol}${entry.actualAmountOut ? '' : ' (est.)'}`;

      const dateCell = document.createElement('td');
      const timestamp = entry.confirmedAt ?? entry.submittedAt;
      dateCell.textContent = new Intl.DateTimeFormat(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(new Date(timestamp));
      dateCell.title = new Date(timestamp).toISOString();

      const transactionCell = document.createElement('td');
      const transactionLink = document.createElement('a');
      transactionLink.href = getExplorerTransactionUrl(entry.hash);
      transactionLink.target = '_blank';
      transactionLink.rel = 'noopener noreferrer';
      transactionLink.textContent = `${entry.hash.slice(0, 8)}…${entry.hash.slice(-6)}`;
      transactionLink.title = entry.hash;
      transactionCell.append(transactionLink);

      row.append(statusCell, fromCell, recipientCell, amountCell, dateCell, transactionCell);
      list.append(row);
    }
  }

  function createAddressLink(address: Address): HTMLAnchorElement {
    const link = document.createElement('a');
    link.className = 'recipient-break';
    link.href = getExplorerAddressUrl(address);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = `${address.slice(0, 8)}…${address.slice(-6)}`;
    link.title = address;
    return link;
  }

  async function loadHistory(refreshReceipts: boolean): Promise<void> {
    const selectedAccount = account;
    if (!selectedAccount) return;
    const requestId = ++requestSequence;
    refreshing = refreshReceipts;
    refreshButton.disabled = refreshing;

    let entries: SwapHistoryEntry[];
    try {
      entries = getSwapHistory(selectedAccount);
      renderEntries(entries);
      status.textContent = entries.length
        ? `${entries.length} Orbit swap${entries.length === 1 ? '' : 's'} saved in this browser.`
        : 'No Orbit swaps are saved for this wallet in this browser yet.';
    } catch (error) {
      list.replaceChildren();
      emptyMessage.hidden = true;
      status.textContent = getSwapErrorMessage(error);
      refreshing = false;
      refreshButton.disabled = !account;
      return;
    }

    if (!refreshReceipts) {
      refreshing = false;
      refreshButton.disabled = !account;
      return;
    }

    const needsReceiptRefresh = entries.filter((entry) =>
      entry.status === 'pending' || (entry.status === 'confirmed' && !entry.actualAmountOut),
    );
    let receiptErrors = 0;
    await Promise.all(needsReceiptRefresh.map(async (entry) => {
      try {
        const details = await getSepoliaSwapReceiptDetails(
          entry.hash,
          entry.receiveSymbol,
          entry.recipient,
        );
        if (details.status === 'pending') return;
        updateSwapHistory(selectedAccount, entry.hash, {
          status: details.status,
          actualAmountOut: details.actualAmountOut?.toString(),
          confirmedAt: details.confirmedAt,
        });
      } catch {
        receiptErrors += 1;
      }
    }));

    if (requestId !== requestSequence || account !== selectedAccount) return;
    try {
      entries = getSwapHistory(selectedAccount);
      renderEntries(entries);
      status.textContent = receiptErrors
        ? `Could not refresh ${receiptErrors} receipt${receiptErrors === 1 ? '' : 's'}; showing saved history.`
        : `${entries.length} Orbit swap${entries.length === 1 ? '' : 's'} saved in this browser.`;
    } catch (error) {
      status.textContent = getSwapErrorMessage(error);
    } finally {
      refreshing = false;
      refreshButton.disabled = !account;
    }
  }

  refreshButton.addEventListener('click', () => void loadHistory(true));
  initializeWalletUi((snapshot) => {
    const nextAccount = snapshot.account as Address | null;
    if (account === nextAccount) return;
    account = nextAccount;
    if (!account) {
      requestSequence += 1;
      list.replaceChildren();
      emptyMessage.hidden = true;
      status.textContent = 'Connect your wallet to view Orbit swaps.';
      refreshButton.disabled = true;
      return;
    }
    status.textContent = 'Loading Orbit swap history…';
    void loadHistory(true);
  });
}
