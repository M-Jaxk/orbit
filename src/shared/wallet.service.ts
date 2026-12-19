import {
  createPublicClient,
  custom,
  erc20Abi,
  formatUnits,
  getAddress,
  type Address,
} from 'viem';
import { sepolia } from 'viem/chains';
import { SEPOLIA_TOKENS } from './token-config.ts';

export const SUPPORTED_CHAIN_ID = sepolia.id;

export interface Erc20BalanceSnapshot {
  name: string;
  symbol: string;
  balance: bigint | null;
  decimals: number;
  error: boolean;
}

export interface WalletSnapshot {
  account: Address | null;
  chainId: number | null;
  nativeBalance: bigint | null;
  tokenBalances: Erc20BalanceSnapshot[];
  loading: boolean;
  error: boolean;
}

const EMPTY_SNAPSHOT: WalletSnapshot = {
  account: null,
  chainId: null,
  nativeBalance: null,
  tokenBalances: [],
  loading: false,
  error: false,
};

function parseChainId(value: string | number): number {
  const chainId = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(chainId) || chainId < 1) {
    throw new Error('The wallet returned an invalid chain ID.');
  }
  return chainId;
}

export function formatTokenBalance(balance: bigint, decimals: number): string {
  const [whole, fraction = ''] = formatUnits(balance, decimals).split('.');
  const fractionalDigits = fraction.slice(0, 6).replace(/0+$/, '');
  return fractionalDigits ? `${whole}.${fractionalDigits}` : whole;
}

export function formatNativeBalance(balance: bigint): string {
  return formatTokenBalance(balance, 18);
}

export function createWalletSession(
  onChange: (snapshot: WalletSnapshot) => void,
  includeTokenBalances = false,
) {
  const provider = window.ethereum;
  const client = provider
    ? createPublicClient({ chain: sepolia, transport: custom(provider) })
    : null;
  let snapshot = { ...EMPTY_SNAPSHOT };
  let requestSequence = 0;
  let disconnectedInApp = false;

  function publish(next: WalletSnapshot): void {
    snapshot = next;
    onChange({ ...snapshot });
  }

  async function readTokenBalances(account: Address): Promise<Erc20BalanceSnapshot[]> {
    const readClient = client;
    if (!readClient) return [];

    return Promise.all(SEPOLIA_TOKENS.map(async (token) => {
      try {
        const [balance, decimals] = await Promise.all([
          readClient.readContract({
            address: token.address,
            abi: erc20Abi,
            functionName: 'balanceOf',
            args: [account],
          }),
          readClient.readContract({
            address: token.address,
            abi: erc20Abi,
            functionName: 'decimals',
          }),
        ]);
        if (decimals !== token.decimals) {
          return {
            name: token.name,
            symbol: token.symbol,
            balance: null,
            decimals: token.decimals,
            error: true,
          };
        }
        return { name: token.name, symbol: token.symbol, balance, decimals, error: false };
      } catch {
        return {
          name: token.name,
          symbol: token.symbol,
          balance: null,
          decimals: token.decimals,
          error: true,
        };
      }
    }));
  }

  async function refresh(
    accountsOverride?: readonly Address[],
    chainIdOverride?: number,
  ): Promise<void> {
    const requestId = ++requestSequence;
    if (!provider) {
      publish({ ...EMPTY_SNAPSHOT, error: true });
      return;
    }

    publish({
      ...snapshot,
      loading: true,
      error: false,
      nativeBalance: null,
      tokenBalances: [],
    });
    try {
      const [accounts, chainIdValue] = await Promise.all([
        accountsOverride ?? provider.request({ method: 'eth_accounts' }),
        chainIdOverride ?? provider.request({ method: 'eth_chainId' }),
      ]);
      if (requestId !== requestSequence) return;

      const account = accounts[0] ? getAddress(accounts[0]) : null;
      const chainId = parseChainId(chainIdValue);
      publish({
        account,
        chainId,
        nativeBalance: null,
        tokenBalances: [],
        loading: false,
        error: false,
      });

      if (!account || chainId !== SUPPORTED_CHAIN_ID || !client) return;

      const [nativeResult, tokenBalances] = await Promise.all([
        client.getBalance({ address: account })
          .then((balance) => ({ balance, error: false }))
          .catch(() => ({ balance: null, error: true })),
        includeTokenBalances ? readTokenBalances(account) : Promise.resolve([]),
      ]);
      const latestChainId = await client.getChainId();
      if (requestId !== requestSequence || snapshot.account !== account) return;
      if (latestChainId !== SUPPORTED_CHAIN_ID) {
        publish({ ...snapshot, chainId: latestChainId, nativeBalance: null, tokenBalances: [] });
        return;
      }

      publish({
        ...snapshot,
        nativeBalance: nativeResult.balance,
        tokenBalances,
        loading: false,
        error: nativeResult.error,
      });
    } catch {
      if (requestId === requestSequence) {
        publish({
          ...snapshot,
          loading: false,
          nativeBalance: null,
          tokenBalances: includeTokenBalances
            ? SEPOLIA_TOKENS.map((token) => ({
              name: token.name,
              symbol: token.symbol,
              balance: null,
              decimals: token.decimals,
              error: true,
            }))
            : [],
          error: true,
        });
      }
    }
  }

  async function connect(): Promise<void> {
    if (!provider) throw new Error('No injected wallet was found in this browser.');
    const accounts = await provider.request({ method: 'eth_requestAccounts' });
    disconnectedInApp = false;
    await refresh(accounts);
  }

  function disconnect(): void {
    disconnectedInApp = true;
    requestSequence += 1;
    publish({
      ...snapshot,
      account: null,
      nativeBalance: null,
      tokenBalances: [],
      loading: false,
      error: false,
    });
  }

  function handleAccountsChanged(accounts: Address[]): void {
    if (disconnectedInApp && accounts.length > 0) return;
    void refresh(accounts);
  }

  function handleChainChanged(chainId: string): void {
    try {
      void refresh(disconnectedInApp ? [] : undefined, parseChainId(chainId));
    } catch {
      publish({
        ...snapshot,
        chainId: null,
        nativeBalance: null,
        tokenBalances: [],
        loading: false,
        error: true,
      });
    }
  }

  function handleDisconnect(): void {
    disconnect();
  }

  provider?.on('accountsChanged', handleAccountsChanged);
  provider?.on('chainChanged', handleChainChanged);
  provider?.on('disconnect', handleDisconnect);
  void refresh();

  return {
    connect,
    disconnect,
    refresh: () => refresh(),
    dispose(): void {
      requestSequence += 1;
      provider?.removeListener('accountsChanged', handleAccountsChanged);
      provider?.removeListener('chainChanged', handleChainChanged);
      provider?.removeListener('disconnect', handleDisconnect);
    },
  };
}
