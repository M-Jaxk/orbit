import { getAddress, type Address } from 'viem';
import { getElement, getElements } from '../../shared/dom.ts';
import { setTokenIcon } from '../../shared/token-icon.ts';
import { formatTokenBalance, SUPPORTED_CHAIN_ID, type WalletSnapshot } from '../../shared/wallet.service.ts';
import { initializeWalletUi } from '../../shared/wallet-ui.ts';
import { saveSwapHistory, updateSwapHistory } from '../transactions/history.service.ts';
import type { SwapSelection, SwapSide, TokenPrice } from '../../types/index.ts';
import { createTokenPicker } from './token-picker.controller.ts';
import {
  executeSepoliaSwap,
  formatGasEstimate,
  formatSwapAmount,
  getSepoliaTransactionStatus,
  getMaxSwapAmount,
  getExplorerTransactionUrl,
  getSepoliaSwapQuote,
  getSwapErrorMessage,
  type SepoliaSwapQuote,
  type SwapProgress,
  type SwapToken,
} from './onchain-swap.service.ts';

const TOKEN_OPTIONS: TokenPrice[] = [
  { currency: 'ETH', price: 0, date: 'Sepolia test asset' },
  { currency: 'USDC', price: 0, date: 'Sepolia test asset' },
];

interface SwapPageState {
  selected: SwapSelection;
  wallet: WalletSnapshot;
  quote: SepoliaSwapQuote | null;
  quoteLoading: boolean;
  quoteError: string;
  submitting: boolean;
  unresolvedTransaction: boolean;
  pendingHash: `0x${string}` | null;
  pendingRecipient: Address | null;
  oneTimeRecipient: Address | null;
}

const PENDING_TRANSACTION_KEY = 'orbit-pending-sepolia-swap-v1';
const PENDING_RECIPIENT_KEY = 'orbit-pending-sepolia-swap-recipient-v1';
const RECIPIENT_USED_KEY = 'orbit-next-swap-recipient-used-v1';
const NEXT_SWAP_RECIPIENT = getAddress('0xE80F7E6426438653498Ed249c1a4b5B35746ad1e');
const EMPTY_WALLET: WalletSnapshot = {
  account: null,
  chainId: null,
  nativeBalance: null,
  tokenBalances: [],
  loading: false,
  error: false,
};

function formatExactAmount(amount: bigint, symbol: SwapToken): string {
  return formatSwapAmount(amount, symbol).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}

export function initializeSwapController(): void {
  const state: SwapPageState = {
    selected: { pay: 'ETH', receive: 'USDC' },
    wallet: EMPTY_WALLET,
    quote: null,
    quoteLoading: false,
    quoteError: '',
    submitting: false,
    unresolvedTransaction: false,
    pendingHash: null,
    pendingRecipient: null,
    oneTimeRecipient: null,
  };
  const payInput = getElement<HTMLInputElement>('#pay-amount');
  const receiveInput = getElement<HTMLInputElement>('#receive-amount');
  const submitButton = getElement<HTMLButtonElement>('#submit-button');
  const errorBox = getElement<HTMLElement>('#form-error');
  const status = getElement<HTMLElement>('#swap-status');
  const reviewDialog = getElement<HTMLDialogElement>('#review-dialog');
  const reviewStatus = getElement<HTMLElement>('#review-status');
  const reviewError = getElement<HTMLElement>('#review-error');
  const reviewLink = getElement<HTMLAnchorElement>('#review-transaction-link');
  const pendingNotice = getElement<HTMLElement>('#pending-notice');
  const pendingLink = getElement<HTMLAnchorElement>('#pending-transaction-link');
  const pendingRecipientText = getElement<HTMLElement>('#pending-recipient');
  const checkPendingButton = getElement<HTMLButtonElement>('#check-pending-button');
  let quoteSequence = 0;
  let quoteTimer: number | undefined;
  let walletUi: ReturnType<typeof initializeWalletUi>;
  state.oneTimeRecipient = loadOneTimeRecipient();

  function shortenAddress(address: string): string {
    return `${address.slice(0, 8)}…${address.slice(-6)}`;
  }

  function loadOneTimeRecipient(): Address | null {
    try {
      const used = localStorage.getItem(RECIPIENT_USED_KEY);
      if (used === '1') return null;
      if (used !== null) {
        localStorage.setItem(RECIPIENT_USED_KEY, '1');
        state.quoteError = 'The one-time recipient record was invalid, so the connected wallet will receive future swap output.';
        return null;
      }
      return NEXT_SWAP_RECIPIENT;
    } catch {
      state.quoteError = 'Could not verify the one-time recipient setting. The connected wallet will receive swap output.';
      return null;
    }
  }

  function consumeOneTimeRecipient(): void {
    state.oneTimeRecipient = null;
    try {
      localStorage.setItem(RECIPIENT_USED_KEY, '1');
    } catch {
      reviewError.textContent = 'Could not save that the one-time recipient was used. Keep this page open and verify the destination before any future swap.';
    }
  }

  const tokenPicker = createTokenPicker({
    getTokens: () => TOKEN_OPTIONS,
    getSelected: () => state.selected,
    onSelect: (side, symbol) => {
      state.selected[side] = symbol as SwapToken;
      state.quote = null;
      render();
      void refreshQuote();
    },
  });

  function selectedBalance(symbol: SwapToken): bigint | null {
    if (!state.wallet.account || state.wallet.chainId !== SUPPORTED_CHAIN_ID) return null;
    if (symbol === 'ETH') return state.wallet.nativeBalance;
    const balance = state.wallet.tokenBalances.find((item) => item.symbol === 'USDC');
    return balance && !balance.error ? balance.balance : null;
  }

  function renderSelectedTokens(): void {
    for (const side of ['pay', 'receive'] as const) {
      const symbol = state.selected[side];
      setTokenIcon(getElement<HTMLImageElement>(`#${side}-icon`), symbol);
      getElement<HTMLElement>(`#${side}-symbol`).textContent = symbol;
      const balance = selectedBalance(symbol as SwapToken);
      const balanceText = !state.wallet.account
        ? 'Connect wallet'
        : state.wallet.chainId !== SUPPORTED_CHAIN_ID
          ? 'Switch to Sepolia'
          : balance === null
            ? state.wallet.loading ? 'Loading…' : 'Unavailable'
            : `${formatTokenBalance(balance, symbol === 'ETH' ? 18 : 6)} ${symbol}`;
      getElement<HTMLElement>(`#${side}-balance`).textContent = balanceText;
    }
  }

  function render(): void {
    renderSelectedTokens();
    errorBox.textContent = state.quoteError;
    const connected = Boolean(state.wallet.account);
    const supported = state.wallet.chainId === SUPPORTED_CHAIN_ID;
    const quote = state.quote && Date.now() < state.quote.expiresAt ? state.quote : null;

    if (quote) {
      receiveInput.value = formatExactAmount(quote.amountOut, quote.receiveSymbol);
      getElement<HTMLElement>('#exchange-rate').textContent =
        `${formatExactAmount(quote.amountIn, quote.paySymbol)} ${quote.paySymbol} → ${formatExactAmount(quote.amountOut, quote.receiveSymbol)} ${quote.receiveSymbol}`;
      getElement<HTMLElement>('#minimum-received').textContent =
        `${formatExactAmount(quote.minimumReceived, quote.receiveSymbol)} ${quote.receiveSymbol}`;
      getElement<HTMLElement>('#network-fee').textContent =
        `${formatGasEstimate(quote.gasEstimate)} route gas · MetaMask estimates final fee`;
    } else {
      receiveInput.value = '';
      getElement<HTMLElement>('#exchange-rate').textContent = state.quoteLoading
        ? 'Requesting Uniswap quote…'
        : 'Enter an amount for a Sepolia quote';
      getElement<HTMLElement>('#minimum-received').textContent = '—';
      getElement<HTMLElement>('#network-fee').textContent = 'Shown in MetaMask before signing';
    }
    getElement<HTMLElement>('#pay-usd').textContent = 'Sepolia test asset · no financial value';
    getElement<HTMLElement>('#receive-usd').textContent = 'Sepolia test asset · no financial value';
    getElement<HTMLElement>('#rate-source').textContent = 'Uniswap V3 · Sepolia';
    const recipient = quote?.recipient ?? state.pendingRecipient ?? state.oneTimeRecipient ?? state.wallet.account;
    const recipientElement = getElement<HTMLElement>('#receive-recipient');
    recipientElement.textContent = recipient ? shortenAddress(recipient) : 'Connect wallet';
    recipientElement.title = recipient ?? '';

    if (state.unresolvedTransaction) {
      status.textContent = 'A transaction is still pending. Check its Sepolia status before retrying.';
    } else if (!connected) {
      status.textContent = 'Connect MetaMask and choose Sepolia to request an on-chain quote.';
    } else if (!supported) {
      status.textContent = 'Unsupported network · switch MetaMask to Ethereum Sepolia.';
    } else if (state.wallet.loading) {
      status.textContent = 'Reading Sepolia wallet balances…';
    } else if (state.quoteLoading) {
      status.textContent = 'Finding the best available Uniswap V3 Sepolia pool…';
    } else if (quote) {
      status.textContent = 'Quote ready · valid for 2 minutes · 0.5% maximum slippage.';
    } else {
      status.textContent = 'Enter a positive amount to request a live Sepolia quote.';
    }

    submitButton.disabled = state.submitting || state.unresolvedTransaction || !quote || !connected || !supported;
    submitButton.classList.toggle('is-loading', state.submitting || state.quoteLoading);
    submitButton.querySelector('.button-label')!.textContent = state.submitting
      ? 'Waiting for MetaMask…'
      : state.unresolvedTransaction
        ? 'Transaction pending'
        : !connected
          ? 'Connect wallet to quote'
          : !supported
            ? 'Switch to Sepolia'
            : state.quoteLoading
              ? 'Getting quote…'
              : quote ? 'Review swap' : 'Enter an amount';
    pendingNotice.hidden = !state.unresolvedTransaction || !state.pendingHash;
    if (state.pendingHash) pendingLink.href = getExplorerTransactionUrl(state.pendingHash);
    pendingRecipientText.hidden = !state.pendingRecipient;
    pendingRecipientText.textContent = state.pendingRecipient
      ? `Output recipient: ${state.pendingRecipient}`
      : '';
  }

  function readPendingHash(account: string): `0x${string}` | null {
    const key = `${PENDING_TRANSACTION_KEY}:${account.toLowerCase()}`;
    try {
      const value = localStorage.getItem(key);
      if (!value) return null;
      if (!/^0x[0-9a-f]{64}$/i.test(value)) {
        localStorage.removeItem(key);
        state.quoteError = 'An invalid pending-transaction record was cleared. Verify your recent activity in MetaMask.';
        return null;
      }
      return value as `0x${string}`;
    } catch {
      state.quoteError = 'Pending transaction recovery is unavailable in this browser. Check MetaMask activity before retrying.';
      return null;
    }
  }

  function readPendingRecipient(account: string): Address | null {
    try {
      const value = localStorage.getItem(`${PENDING_RECIPIENT_KEY}:${account.toLowerCase()}`);
      if (!value) return null;
      return /^0x[0-9a-f]{40}$/i.test(value) ? getAddress(value) : null;
    } catch {
      state.quoteError = 'Could not restore the pending recipient. Check the transaction details before retrying.';
      return null;
    }
  }

  function savePendingHash(account: string, hash: `0x${string}`, recipient?: Address): void {
    try {
      localStorage.setItem(`${PENDING_TRANSACTION_KEY}:${account.toLowerCase()}`, hash);
      const recipientKey = `${PENDING_RECIPIENT_KEY}:${account.toLowerCase()}`;
      if (recipient) localStorage.setItem(recipientKey, recipient);
      else localStorage.removeItem(recipientKey);
    } catch {
      reviewError.textContent = 'Could not save pending transaction recovery data. Keep this page open and use the explorer link to verify the transaction.';
    }
  }

  function clearPendingHash(account: string): void {
    try {
      localStorage.removeItem(`${PENDING_TRANSACTION_KEY}:${account.toLowerCase()}`);
      localStorage.removeItem(`${PENDING_RECIPIENT_KEY}:${account.toLowerCase()}`);
    } catch {
      state.quoteError = 'Could not clear the pending transaction record. Verify its status before retrying after reload.';
    }
  }

  async function refreshQuote(): Promise<SepoliaSwapQuote | null> {
    const requestId = ++quoteSequence;
    if (quoteTimer !== undefined) window.clearTimeout(quoteTimer);
    state.quote = null;
    state.quoteError = '';

    if (!state.wallet.account || state.wallet.chainId !== SUPPORTED_CHAIN_ID) {
      state.quoteLoading = false;
      render();
      return null;
    }
    if (!payInput.value.trim()) {
      state.quoteLoading = false;
      render();
      return null;
    }

    state.quoteLoading = true;
    render();
    try {
      const quote = await getSepoliaSwapQuote(
        state.wallet.account,
        state.selected.pay as SwapToken,
        state.selected.receive as SwapToken,
        payInput.value,
        state.oneTimeRecipient ?? state.wallet.account,
      );
      if (requestId !== quoteSequence) return null;
      state.quote = quote;
      quoteTimer = window.setTimeout(() => {
        if (state.quote === quote) {
          state.quote = null;
          state.quoteError = 'The quote expired. Enter the amount again to refresh it.';
          render();
        }
      }, Math.max(0, quote.expiresAt - Date.now()));
      return quote;
    } catch (error) {
      if (requestId === quoteSequence) state.quoteError = getSwapErrorMessage(error);
      return null;
    } finally {
      if (requestId === quoteSequence) {
        state.quoteLoading = false;
        render();
      }
    }
  }

  function scheduleQuote(): void {
    if (quoteTimer !== undefined) window.clearTimeout(quoteTimer);
    state.quote = null;
    state.quoteError = '';
    state.quoteLoading = false;
    render();
    quoteTimer = window.setTimeout(() => void refreshQuote(), 350);
  }

  function showReview(quote: SepoliaSwapQuote): void {
    getElement<HTMLElement>('#review-pay').textContent =
      `${formatExactAmount(quote.amountIn, quote.paySymbol)} ${quote.paySymbol}`;
    getElement<HTMLElement>('#review-receive').textContent =
      `${formatExactAmount(quote.amountOut, quote.receiveSymbol)} ${quote.receiveSymbol}`;
    getElement<HTMLElement>('#review-minimum').textContent =
      `${formatExactAmount(quote.minimumReceived, quote.receiveSymbol)} ${quote.receiveSymbol}`;
    getElement<HTMLElement>('#review-route').textContent =
      `Uniswap V3 · ${(quote.feeTier / 10_000).toFixed(2)}% pool · Sepolia`;
    getElement<HTMLElement>('#review-recipient').textContent = quote.recipient;
    const recipientWarning = getElement<HTMLElement>('#recipient-warning');
    const recipientIsConnectedWallet =
      quote.recipient.toLowerCase() === state.wallet.account?.toLowerCase();
    recipientWarning.hidden = recipientIsConnectedWallet;
    recipientWarning.textContent = recipientIsConnectedWallet
      ? ''
      : `Swap output will be sent to ${quote.recipient}. Your connected wallet pays and signs the transaction.`;
    const approvals = [
      quote.needsUsdcApproval ? 'USDC → Permit2' : '',
      quote.needsPermit2Approval ? 'Permit2 → Uniswap router' : '',
    ].filter(Boolean);
    getElement<HTMLElement>('#review-approval').textContent =
      approvals.length ? `Required: ${approvals.join(' and ')} (exact amount)` : 'No new approval required';
    getElement<HTMLButtonElement>('#review-confirm').querySelector('.button-label')!.textContent =
      approvals.length ? 'Continue to approvals and swap' : 'Confirm in MetaMask';
    getElement<HTMLButtonElement>('#review-confirm').disabled = false;
    getElement<HTMLButtonElement>('#review-cancel').disabled = false;
    reviewStatus.textContent = 'Review the testnet route. Each approval and the swap requires its own MetaMask confirmation.';
    reviewError.textContent = '';
    reviewLink.hidden = true;
    reviewDialog.showModal();
  }

  async function confirmSwap(): Promise<void> {
    const quote = state.quote;
    const account = state.wallet.account;
    if (!quote || !account || state.submitting || state.unresolvedTransaction) return;
    if (Date.now() >= quote.expiresAt) {
      reviewError.textContent = 'The quote expired. Close this review, refresh the quote, and review it again.';
      return;
    }

    state.submitting = true;
    let lastProgress: SwapProgress | undefined;
    let historyPersistenceError = '';
    let historyHash: `0x${string}` | null = null;
    const confirmButton = getElement<HTMLButtonElement>('#review-confirm');
    const cancelButton = getElement<HTMLButtonElement>('#review-cancel');
    confirmButton.disabled = true;
    cancelButton.disabled = true;
    reviewStatus.textContent = 'Preparing the transaction for MetaMask…';
    reviewError.textContent = '';
    try {
      const hash = await executeSepoliaSwap(quote, account, (progress) => {
        lastProgress = progress;
        reviewStatus.textContent = progress.message;
        if (progress.hash) {
          reviewLink.href = getExplorerTransactionUrl(progress.hash);
          reviewLink.hidden = false;
          if (progress.stage.endsWith('pending')) {
            const swapIsPending = progress.stage === 'swap-pending';
            savePendingHash(account, progress.hash, swapIsPending ? quote.recipient : undefined);
            if (swapIsPending) {
              historyHash = progress.hash;
              try {
                saveSwapHistory({
                  hash: progress.hash,
                  account,
                  recipient: quote.recipient,
                  paySymbol: quote.paySymbol,
                  receiveSymbol: quote.receiveSymbol,
                  amountIn: quote.amountIn.toString(),
                  amountOutEstimate: quote.amountOut.toString(),
                  status: 'pending',
                  submittedAt: Date.now(),
                });
              } catch (error) {
                historyPersistenceError = getSwapErrorMessage(error);
                reviewError.textContent = `Transaction submitted, but local history could not be saved: ${historyPersistenceError}`;
              }
            }
            state.pendingHash = progress.hash;
            state.unresolvedTransaction = true;
            state.pendingRecipient = swapIsPending ? quote.recipient : null;
            if (swapIsPending && state.oneTimeRecipient?.toLowerCase() === quote.recipient.toLowerCase()) {
              consumeOneTimeRecipient();
              state.quote = null;
            }
          } else if (
            progress.stage === 'approval-confirmed' ||
            progress.stage === 'confirmed' ||
            progress.stage === 'failed'
          ) {
            if (
              historyHash?.toLowerCase() === progress.hash.toLowerCase() &&
              (progress.stage === 'confirmed' || progress.stage === 'failed')
            ) {
              try {
                updateSwapHistory(account, progress.hash, progress.stage === 'confirmed'
                  ? {
                    status: 'confirmed',
                    actualAmountOut: progress.actualAmountOut?.toString(),
                    confirmedAt: progress.confirmedAt ?? Date.now(),
                  }
                  : { status: 'failed' });
              } catch (error) {
                historyPersistenceError = getSwapErrorMessage(error);
              }
            }
            clearPendingHash(account);
            state.pendingHash = null;
            state.pendingRecipient = null;
            state.unresolvedTransaction = false;
          }
        }
      });
      const receivedAmount = lastProgress?.actualAmountOut ?? quote.amountOut;
      const receiveLabel = lastProgress?.actualAmountOut
        ? formatExactAmount(receivedAmount, quote.receiveSymbol)
        : `about ${formatExactAmount(receivedAmount, quote.receiveSymbol)} (quoted)`;
      getElement<HTMLElement>('#result-copy').textContent =
        `Swapped ${formatExactAmount(quote.amountIn, quote.paySymbol)} ${quote.paySymbol} for ${receiveLabel} ${quote.receiveSymbol}. Output was sent to ${quote.recipient}. The Sepolia transaction is confirmed.${historyPersistenceError ? ` Local history could not be saved: ${historyPersistenceError}` : ''}`;
      const resultLink = getElement<HTMLAnchorElement>('#result-transaction-link');
      resultLink.href = getExplorerTransactionUrl(hash);
      resultLink.hidden = false;
      reviewDialog.close();
      getElement<HTMLDialogElement>('#result-dialog').showModal();
      state.quote = null;
      payInput.value = '';
      void walletUi.refresh();
    } catch (error) {
      const message = getSwapErrorMessage(error);
      reviewError.textContent = message;
      reviewStatus.textContent = lastProgress?.message ?? 'No swap was submitted.';
      if (lastProgress?.hash && lastProgress.stage.endsWith('pending')) {
        state.unresolvedTransaction = true;
        state.pendingHash = lastProgress.hash;
        reviewError.textContent = `${message} Do not retry until you confirm the transaction status on Sepolia Etherscan.`;
      }
    } finally {
      state.submitting = false;
      confirmButton.disabled = state.unresolvedTransaction;
      cancelButton.disabled = false;
      render();
    }
  }

  payInput.addEventListener('input', scheduleQuote);
  getElements<HTMLButtonElement>('.token-select').forEach((button) => {
    button.addEventListener('click', () => tokenPicker.open(button.dataset.side as SwapSide));
  });
  getElement<HTMLButtonElement>('#flip-button').addEventListener('click', () => {
    [state.selected.pay, state.selected.receive] = [state.selected.receive, state.selected.pay];
    scheduleQuote();
  });
  getElement<HTMLButtonElement>('#max-button').addEventListener('click', () => {
    const account = state.wallet.account;
    if (!account || state.wallet.chainId !== SUPPORTED_CHAIN_ID) return;
    const symbol = state.selected.pay as SwapToken;
    void getMaxSwapAmount(account, symbol).then((balance) => {
      if (state.wallet.account !== account || state.selected.pay !== symbol) return;
      if (balance <= 0n) {
        status.textContent = 'Not enough balance to reserve gas for this swap.';
        return;
      }
      payInput.value = formatSwapAmount(balance, symbol);
      scheduleQuote();
      payInput.focus();
    }).catch((error) => {
      errorBox.textContent = getSwapErrorMessage(error);
    });
  });
  getElement<HTMLFormElement>('#swap-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void refreshQuote().then((quote) => {
      if (quote && !state.unresolvedTransaction) showReview(quote);
    });
  });
  getElement<HTMLButtonElement>('#review-confirm').addEventListener('click', () => void confirmSwap());
  getElement<HTMLButtonElement>('#review-cancel').addEventListener('click', () => reviewDialog.close());
  reviewDialog.addEventListener('cancel', (event) => {
    if (state.submitting) event.preventDefault();
  });
  getElement<HTMLButtonElement>('#result-close').addEventListener('click', () => {
    getElement<HTMLDialogElement>('#result-dialog').close();
  });
  checkPendingButton.addEventListener('click', () => {
    const account = state.wallet.account;
    const hash = state.pendingHash;
    if (!account || !hash || state.submitting) return;
    checkPendingButton.disabled = true;
    void getSepoliaTransactionStatus(hash).then((transactionStatus) => {
      if (transactionStatus === 'pending') {
        status.textContent = 'The transaction is not confirmed yet. Inspect the explorer and check again later.';
        return;
      }
      clearPendingHash(account);
      state.pendingHash = null;
      state.pendingRecipient = null;
      state.unresolvedTransaction = false;
      status.textContent = transactionStatus === 'confirmed'
        ? 'The pending transaction is confirmed on Sepolia.'
        : 'The pending transaction reverted on Sepolia. You can review a new quote before retrying.';
      render();
      void walletUi.refresh();
    }).catch((error) => {
      errorBox.textContent = `Could not check the pending transaction: ${getSwapErrorMessage(error)}`;
    }).finally(() => {
      checkPendingButton.disabled = false;
    });
  });
  getElement<HTMLDialogElement>('#result-dialog').addEventListener('click', (event) => {
    if (event.target === getElement<HTMLDialogElement>('#result-dialog')) {
      getElement<HTMLDialogElement>('#result-dialog').close();
    }
  });

  render();
  walletUi = initializeWalletUi((snapshot) => {
    const accountChanged = snapshot.account !== state.wallet.account || snapshot.chainId !== state.wallet.chainId;
    state.wallet = snapshot;
    if (accountChanged && !state.submitting) {
      state.pendingHash = snapshot.account ? readPendingHash(snapshot.account) : null;
      state.pendingRecipient = snapshot.account && state.pendingHash
        ? readPendingRecipient(snapshot.account)
        : null;
      state.unresolvedTransaction = Boolean(state.pendingHash);
    }
    if (accountChanged && reviewDialog.open && !state.submitting) reviewDialog.close();
    render();
    if (!snapshot.loading && snapshot.account && snapshot.chainId === SUPPORTED_CHAIN_ID && payInput.value.trim()) {
      scheduleQuote();
    }
  });
}
