import { getElement } from '../../shared/dom.ts';
import {
  formatNativeBalance,
  formatTokenBalance,
  SUPPORTED_CHAIN_ID,
  type WalletSnapshot,
} from '../../shared/wallet.service.ts';
import { initializeWalletUi } from '../../shared/wallet-ui.ts';

const ICON_ROOT = 'https://raw.githubusercontent.com/Switcheo/token-icons/main/tokens/';

interface WalletAsset {
  symbol: string;
  name: string;
  detail: string;
  amount: string | null;
}

export function initializeBalancesController(): void {
  const list = getElement<HTMLDivElement>('#holdings-list');
  const filter = getElement<HTMLInputElement>('#holding-filter');
  const emptyMessage = getElement<HTMLElement>('#empty-holdings');
  const status = getElement<HTMLElement>('#balance-status');
  let walletSnapshot: WalletSnapshot = {
    account: null,
    chainId: null,
    nativeBalance: null,
    tokenBalances: [],
    loading: false,
    error: false,
  };

  function showMessage(message: string): void {
    list.replaceChildren();
    emptyMessage.textContent = message;
    emptyMessage.hidden = false;
  }

  function renderHoldings(query = ''): void {
    emptyMessage.hidden = true;

    if (!window.ethereum) {
      status.textContent = 'Wallet extension not detected';
      showMessage('Install an injected wallet, such as MetaMask, to view your Sepolia assets.');
      return;
    }
    if (!walletSnapshot.account) {
      status.textContent = 'Connect your wallet to load on-chain balances';
      showMessage('Connect your wallet to view its Sepolia ETH and verified USDC balances.');
      return;
    }
    if (walletSnapshot.chainId !== SUPPORTED_CHAIN_ID) {
      status.textContent = 'Switch to Sepolia to load on-chain balances';
      showMessage('Switch your wallet to Ethereum Sepolia to view these assets.');
      return;
    }
    if (walletSnapshot.loading) {
      status.textContent = 'Reading balances from Sepolia…';
      list.replaceChildren();
      const loading = document.createElement('div');
      loading.className = 'holdings-loading';
      const spinner = document.createElement('span');
      spinner.className = 'loading-spinner';
      spinner.setAttribute('aria-hidden', 'true');
      loading.append(spinner, document.createTextNode('Reading wallet assets…'));
      list.append(loading);
      return;
    }

    const assets: WalletAsset[] = [
      {
        symbol: 'ETH',
        name: 'Ether',
        detail: 'Native Sepolia asset',
        amount: walletSnapshot.nativeBalance === null
          ? null
          : formatNativeBalance(walletSnapshot.nativeBalance),
      },
      ...walletSnapshot.tokenBalances.map((token) => ({
        symbol: token.symbol,
        name: token.name,
        detail: 'Verified Sepolia token',
        amount: token.balance === null
          ? null
          : formatTokenBalance(token.balance, token.decimals),
      })),
    ];
    const normalizedQuery = query.trim().toLowerCase();
    const filteredAssets = assets.filter((asset) =>
      asset.symbol.toLowerCase().includes(normalizedQuery)
      || asset.name.toLowerCase().includes(normalizedQuery),
    );

    list.replaceChildren();
    if (filteredAssets.length === 0) {
      status.textContent = 'Live Sepolia balances · verified assets only';
      showMessage('No supported assets match your search.');
      return;
    }

    const hasReadError = walletSnapshot.error
      || walletSnapshot.tokenBalances.some((token) => token.error);
    status.textContent = hasReadError
      ? 'Some balances could not be read · check your wallet connection'
      : 'Live Sepolia balances · verified assets only';

    for (const asset of filteredAssets) {
      const row = document.createElement('article');
      row.className = 'holding-row';

      const identity = document.createElement('div');
      identity.className = 'holding-identity';
      identity.append(createIcon(asset.symbol), createTokenText(asset.name, asset.detail));

      const values = document.createElement('div');
      values.className = 'holding-values';
      const quantity = document.createElement('strong');
      quantity.textContent = asset.amount === null
        ? 'Balance unavailable'
        : `${asset.amount} ${asset.symbol}`;
      const network = document.createElement('span');
      network.textContent = 'Sepolia · on-chain';
      values.append(quantity, network);
      row.append(identity, values);
      list.append(row);
    }
  }

  function createIcon(symbol: string): HTMLElement {
    const image = document.createElement('img');
    image.className = 'holding-icon';
    image.alt = '';
    image.src = `${ICON_ROOT}${encodeURIComponent(symbol)}.svg`;
    image.onerror = () => {
      image.onerror = null;
      const fallbackIcon = document.createElement('span');
      fallbackIcon.className = 'holding-icon icon-missing';
      fallbackIcon.textContent = symbol.slice(0, 1);
      fallbackIcon.setAttribute('aria-hidden', 'true');
      image.replaceWith(fallbackIcon);
    };
    return image;
  }

  function createTokenText(name: string, detail: string): HTMLElement {
    const text = document.createElement('div');
    text.className = 'holding-token-text';
    const tokenName = document.createElement('strong');
    tokenName.textContent = name;
    const tokenDetail = document.createElement('span');
    tokenDetail.textContent = detail;
    text.append(tokenName, tokenDetail);
    return text;
  }

  filter.addEventListener('input', () => renderHoldings(filter.value));
  initializeWalletUi((snapshot) => {
    walletSnapshot = snapshot;
    renderHoldings(filter.value);
  });
  renderHoldings(filter.value);
}
