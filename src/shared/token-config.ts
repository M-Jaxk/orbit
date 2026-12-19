import type { Address } from 'viem';

export interface ReadOnlyErc20 {
  name: string;
  symbol: string;
  address: Address;
  decimals: number;
}

export const SEPOLIA_TOKENS: readonly ReadOnlyErc20[] = [
  {
    name: 'USD Coin',
    symbol: 'USDC',
    address: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
    decimals: 6,
  },
];
