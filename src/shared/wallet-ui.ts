import { showToast } from '../errors/app-error.ts';
import { getElement } from './dom.ts';
import {
  createWalletSession,
  formatNativeBalance,
  formatTokenBalance,
  SUPPORTED_CHAIN_ID,
  type WalletSnapshot,
} from './wallet.service.ts';

function shortenAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function initializeWalletUi(
  onSnapshot?: (snapshot: WalletSnapshot) => void,
): { getSnapshot: () => WalletSnapshot; refresh: () => Promise<void> } {
  const button = getElement<HTMLButtonElement>('#wallet-button');
  const status = getElement<HTMLElement>('#wallet-status');
  const nativeBalance = document.querySelector<HTMLElement>('#wallet-native-balance');
  const tokenBalances = document.querySelector<HTMLElement>('#wallet-erc20-balances');
  let latestSnapshot: WalletSnapshot = {
    account: null,
    chainId: null,
    nativeBalance: null,
    tokenBalances: [],
    loading: false,
    error: false,
  };

  function render(snapshot: WalletSnapshot): void {
    const connected = Boolean(snapshot.account);
    const supported = snapshot.chainId === SUPPORTED_CHAIN_ID;

    if (!window.ethereum) {
      button.textContent = 'Wallet unavailable';
      button.setAttribute('aria-label', 'No injected wallet detected');
      status.textContent = 'Install an injected EVM wallet to connect.';
    } else if (!connected) {
      button.textContent = 'Connect wallet';
      button.setAttribute('aria-label', 'Connect an injected EVM wallet');
      status.textContent = 'Sepolia testnet · connect wallet to review a swap';
    } else if (!supported) {
      button.textContent = 'Wrong network';
      button.setAttribute('aria-label', `Connected wallet is on unsupported chain ${snapshot.chainId ?? 'unknown'}`);
      status.textContent = `Unsupported network${snapshot.chainId ? ` · chain ${snapshot.chainId}` : ''}. Switch to Sepolia in your wallet.`;
    } else {
      button.textContent = shortenAddress(snapshot.account!);
      button.setAttribute('aria-label', `Disconnect wallet ${snapshot.account}`);
      status.textContent = 'Sepolia · wallet connected · transactions require your confirmation';
    }

    button.disabled = !window.ethereum;
    button.classList.toggle('wallet-connected', connected && supported);

    if (nativeBalance) {
      nativeBalance.classList.toggle(
        'is-value',
        connected && supported && !snapshot.loading && snapshot.nativeBalance !== null,
      );
      if (!connected) {
        nativeBalance.textContent = 'Connect a wallet to read its Sepolia test ETH balance.';
      } else if (!supported) {
        nativeBalance.textContent = 'Switch to Sepolia in your wallet to read test ETH.';
      } else if (snapshot.loading) {
        nativeBalance.textContent = 'Reading Sepolia balance…';
      } else if (snapshot.nativeBalance !== null) {
        nativeBalance.textContent = `${formatNativeBalance(snapshot.nativeBalance)} Sepolia ETH`;
      } else if (snapshot.error) {
        nativeBalance.textContent = 'Could not read the wallet balance. Try reconnecting.';
      } else {
        nativeBalance.textContent = 'Sepolia balance unavailable.';
      }
    }

    renderTokenBalances(snapshot, tokenBalances);
  }

  const session = createWalletSession((snapshot) => {
    latestSnapshot = snapshot;
    render(snapshot);
    onSnapshot?.(snapshot);
  }, Boolean(tokenBalances));
  button.addEventListener('click', () => {
    const connectedAddress = button.classList.contains('wallet-connected');
    const snapshotStatus = status.textContent ?? '';
    if (connectedAddress) {
      session.disconnect();
      showToast('Disconnected in Orbit. Wallet site permission is managed in your wallet.');
    } else if (snapshotStatus.startsWith('Unsupported network')) {
      showToast('Switch your wallet to Ethereum Sepolia. Orbit will not change networks automatically.');
    } else {
      void session.connect().catch(() => {
        showToast('Wallet connection was rejected or could not be completed.');
      });
    }
  });

  window.addEventListener('pagehide', () => session.dispose(), { once: true });
  return {
    getSnapshot: () => latestSnapshot,
    refresh: () => session.refresh(),
  };
}

function renderTokenBalances(
  snapshot: WalletSnapshot,
  container: HTMLElement | null,
): void {
  if (!container) return;
  container.replaceChildren();

  if (!snapshot.account) {
    container.textContent = 'Connect a wallet to read allowlisted test-token balances.';
    return;
  }
  if (snapshot.chainId !== SUPPORTED_CHAIN_ID) {
    container.textContent = 'Switch to Sepolia to read test-token balances.';
    return;
  }
  if (snapshot.loading) {
    container.textContent = 'Reading verified Sepolia token balances…';
    return;
  }

  for (const token of snapshot.tokenBalances) {
    const row = document.createElement('div');
    row.className = 'wallet-token-row';
    const name = document.createElement('span');
    name.textContent = `${token.name} · ${token.symbol}`;
    const amount = document.createElement('strong');
    amount.textContent = token.error || token.balance === null
      ? 'Balance unavailable · reconnect to retry'
      : `${formatTokenBalance(token.balance, token.decimals)} ${token.symbol}`;
    row.append(name, amount);
    container.append(row);
  }
}
