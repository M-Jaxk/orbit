import {
  createPublicClient,
  createWalletClient,
  custom,
  decodeEventLog,
  encodeAbiParameters,
  encodePacked,
  erc20Abi,
  formatUnits,
  getAddress,
  http,
  parseAbi,
  parseAbiItem,
  parseAbiParameters,
  parseUnits,
  TransactionNotFoundError,
  type Address,
  type Hash,
  type Hex,
} from 'viem';
import { sepolia } from 'viem/chains';
import { AppError } from '../../errors/app-error.ts';
import { SEPOLIA_TOKENS } from '../../shared/token-config.ts';
import { SUPPORTED_CHAIN_ID } from '../../shared/wallet.service.ts';

export type SwapToken = 'ETH' | 'USDC';

export interface SepoliaSwapQuote {
  paySymbol: SwapToken;
  receiveSymbol: SwapToken;
  recipient: Address;
  amountIn: bigint;
  amountOut: bigint;
  minimumReceived: bigint;
  feeTier: number;
  gasEstimate: bigint;
  needsUsdcApproval: boolean;
  needsPermit2Approval: boolean;
  expiresAt: number;
}

export interface SwapProgress {
  stage: 'approval' | 'approval-pending' | 'approval-confirmed' | 'swap' | 'swap-pending' | 'confirmed' | 'failed';
  message: string;
  hash?: Hash;
  actualAmountOut?: bigint;
  confirmedAt?: number;
}

export type SepoliaTransactionStatus = 'pending' | 'confirmed' | 'failed';

export interface SepoliaSwapReceiptDetails {
  status: SepoliaTransactionStatus;
  actualAmountOut?: bigint;
  confirmedAt?: number;
}

const USDC = SEPOLIA_TOKENS[0].address;
const WETH = '0xfff9976782d46cc05630d1f6ebab18b2324d6b14' as Address;
const QUOTER_V2 = '0xEd1f6473345F45b75F8179591dd5bA1888cf2FB3' as Address;
const UNIVERSAL_ROUTER = '0x3A9D48AB9751398BbFa63ad67599Bb04e4BdF98b' as Address;
const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3' as Address;
const SLIPPAGE_BPS = 50n;
const BASIS_POINTS = 10_000n;
const QUOTE_TTL_MS = 120_000;
const FEE_TIERS = [100, 500, 3000, 10_000] as const;
const QUOTER_ABI = parseAbi([
  'function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut,uint160 sqrtPriceX96After,uint32 initializedTicksCrossed,uint256 gasEstimate)',
]);
const ROUTER_ABI = parseAbi([
  'function execute(bytes commands,bytes[] inputs,uint256 deadline) payable',
]);
const PERMIT2_ABI = parseAbi([
  'function allowance(address user,address token,address spender) view returns (uint160 amount,uint48 expiration,uint48 nonce)',
  'function approve(address token,address spender,uint160 amount,uint48 expiration)',
]);
const TRANSFER_EVENT = parseAbiItem('event Transfer(address indexed from,address indexed to,uint256 value)');
const WETH_WITHDRAWAL_EVENT = parseAbiItem('event Withdrawal(address indexed src,uint256 wad)');

const publicClient = createPublicClient({
  chain: sepolia,
  transport: http(),
});

function getProvider(): NonNullable<Window['ethereum']> {
  if (!window.ethereum) throw new AppError('Connect an injected wallet before requesting a Sepolia quote.');
  return window.ethereum;
}

function getTokenDecimals(symbol: SwapToken): number {
  return symbol === 'ETH' ? 18 : SEPOLIA_TOKENS[0].decimals;
}

function parseAmount(amount: string, symbol: SwapToken): bigint {
  let parsed: bigint;
  try {
    parsed = parseUnits(amount.trim(), getTokenDecimals(symbol));
  } catch {
    throw new AppError(`Enter a valid ${symbol} amount with no more than ${getTokenDecimals(symbol)} decimal places.`);
  }
  if (parsed <= 0n) throw new AppError('Amount must be greater than zero.');
  if (symbol === 'USDC' && parsed > (1n << 160n) - 1n) {
    throw new AppError('Amount exceeds the maximum Permit2 approval size.');
  }
  return parsed;
}

async function assertWallet(account: Address): Promise<void> {
  const provider = getProvider();
  const [chainIdHex, accounts] = await Promise.all([
    provider.request({ method: 'eth_chainId' }),
    provider.request({ method: 'eth_accounts' }),
  ]);
  if (Number(chainIdHex) !== SUPPORTED_CHAIN_ID) {
    throw new AppError('Switch MetaMask to Ethereum Sepolia before continuing.');
  }
  if (accounts[0]?.toLowerCase() !== account.toLowerCase()) {
    throw new AppError('The connected MetaMask account changed. Connect the account again and refresh the quote.');
  }
}

async function getAllowanceState(account: Address, amount: bigint): Promise<{
  needsUsdcApproval: boolean;
  needsPermit2Approval: boolean;
}> {
  const [tokenAllowance, permit2Allowance] = await Promise.all([
    publicClient.readContract({
      address: USDC,
      abi: erc20Abi,
      functionName: 'allowance',
      args: [account, PERMIT2],
    }),
    publicClient.readContract({
      address: PERMIT2,
      abi: PERMIT2_ABI,
      functionName: 'allowance',
      args: [account, USDC, UNIVERSAL_ROUTER],
    }),
  ]);
  const [permitAmount, permitExpiration] = permit2Allowance;
  const now = Math.floor(Date.now() / 1000);
  return {
    needsUsdcApproval: tokenAllowance < amount,
    needsPermit2Approval: permitAmount < amount || permitExpiration <= now + 300,
  };
}

export async function getSepoliaSwapQuote(
  account: Address,
  paySymbol: SwapToken,
  receiveSymbol: SwapToken,
  inputAmount: string,
  recipient: Address = account,
): Promise<SepoliaSwapQuote> {
  if (paySymbol === receiveSymbol) {
    throw new AppError('Choose two different assets.');
  }
  await assertWallet(account);
  const amountIn = parseAmount(inputAmount, paySymbol);
  const balance = paySymbol === 'ETH'
    ? await publicClient.getBalance({ address: account })
    : await publicClient.readContract({
      address: USDC,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [account],
    });
  if (amountIn > balance) throw new AppError(`Insufficient Sepolia ${paySymbol} balance.`);

  const tokenIn = paySymbol === 'ETH' ? WETH : USDC;
  const tokenOut = receiveSymbol === 'ETH' ? WETH : USDC;
  const results = await Promise.allSettled(FEE_TIERS.map(async (feeTier) => {
    const quote = await publicClient.readContract({
      address: QUOTER_V2,
      abi: QUOTER_ABI,
      functionName: 'quoteExactInputSingle',
      args: [{
        tokenIn,
        tokenOut,
        amountIn,
        fee: feeTier,
        sqrtPriceLimitX96: 0n,
      }],
    });
    return { feeTier, amountOut: quote[0], gasEstimate: quote[3] };
  }));
  const availableQuotes = results.flatMap((result) =>
    result.status === 'fulfilled' && result.value.amountOut > 0n ? [result.value] : [],
  );
  const best = availableQuotes.reduce<(typeof availableQuotes)[number] | null>(
    (current, candidate) => !current || candidate.amountOut > current.amountOut ? candidate : current,
    null,
  );
  if (!best) {
    throw new AppError('Uniswap V3 could not return a Sepolia quote. Check the network and refresh before retrying.');
  }

  const minimumReceived = best.amountOut * (BASIS_POINTS - SLIPPAGE_BPS) / BASIS_POINTS;
  if (minimumReceived === 0n) {
    throw new AppError('The quoted output is too small to enforce the configured minimum received.');
  }
  const allowanceState = paySymbol === 'USDC'
    ? await getAllowanceState(account, amountIn)
    : { needsUsdcApproval: false, needsPermit2Approval: false };

  return {
    paySymbol,
    receiveSymbol,
    recipient: getAddress(recipient),
    amountIn,
    amountOut: best.amountOut,
    minimumReceived,
    feeTier: best.feeTier,
    gasEstimate: best.gasEstimate,
    ...allowanceState,
    expiresAt: Date.now() + QUOTE_TTL_MS,
  };
}

export async function getMaxSwapAmount(account: Address, symbol: SwapToken): Promise<bigint> {
  await assertWallet(account);
  if (symbol === 'USDC') {
    return publicClient.readContract({
      address: USDC,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [account],
    });
  }
  const [balance, gasPrice] = await Promise.all([
    publicClient.getBalance({ address: account }),
    publicClient.getGasPrice(),
  ]);
  const gasReserve = gasPrice * 300_000n;
  return balance > gasReserve ? balance - gasReserve : 0n;
}

function buildRouterCall(quote: SepoliaSwapQuote): {
  commands: Hex;
  inputs: Hex[];
  value: bigint;
} {
  const tokenIn = quote.paySymbol === 'ETH' ? WETH : USDC;
  const tokenOut = quote.receiveSymbol === 'ETH' ? WETH : USDC;
  const path = encodePacked(
    ['address', 'uint24', 'address'],
    [tokenIn, quote.feeTier, tokenOut],
  );
  const swapInput = encodeAbiParameters(
    parseAbiParameters('address recipient,uint256 amountIn,uint256 amountOutMin,bytes path,bool payerIsUser,uint256[] minHopPriceX36'),
    [
      quote.paySymbol === 'ETH' ? quote.recipient : UNIVERSAL_ROUTER,
      quote.amountIn,
      quote.minimumReceived,
      path,
      quote.paySymbol === 'USDC',
      [],
    ],
  );

  if (quote.paySymbol === 'ETH') {
    const wrapInput = encodeAbiParameters(
      parseAbiParameters('address recipient,uint256 amountMin'),
      [UNIVERSAL_ROUTER, quote.amountIn],
    );
    return { commands: '0x0b00', inputs: [wrapInput, swapInput], value: quote.amountIn };
  }

  const unwrapInput = encodeAbiParameters(
    parseAbiParameters('address recipient,uint256 amountMin'),
    [quote.recipient, quote.minimumReceived],
  );
  return { commands: '0x000c', inputs: [swapInput, unwrapInput], value: 0n };
}

async function waitForSuccess(hash: Hash, progress: (value: SwapProgress) => void, message: string): Promise<void> {
  progress({ stage: 'approval-pending', message, hash });
  const receipt = await publicClient.waitForTransactionReceipt({
    hash,
    confirmations: 1,
    timeout: 180_000,
  });
  if (receipt.status !== 'success') {
    progress({ stage: 'failed', message: `${message} reverted on Sepolia.`, hash });
    throw new AppError(`${message} failed on-chain. Inspect the transaction before trying again.`);
  }
  progress({ stage: 'approval-confirmed', message: `${message} confirmed on Sepolia.`, hash });
}

export async function getSepoliaTransactionStatus(hash: Hash): Promise<SepoliaTransactionStatus> {
  try {
    const receipt = await publicClient.getTransactionReceipt({ hash });
    return receipt.status === 'success' ? 'confirmed' : 'failed';
  } catch (error) {
    if (error instanceof TransactionNotFoundError) return 'pending';
    throw error;
  }
}

function getReceivedAmount(
  receipt: Awaited<ReturnType<typeof publicClient.getTransactionReceipt>>,
  receiveSymbol: SwapToken,
  recipient: Address,
): bigint | undefined {
  let received = 0n;
  for (const log of receipt.logs) {
    try {
      if (receiveSymbol === 'USDC' && log.address.toLowerCase() === USDC.toLowerCase()) {
        const event = decodeEventLog({ abi: [TRANSFER_EVENT], data: log.data, topics: log.topics });
        if (event.eventName === 'Transfer' && event.args.to.toLowerCase() === recipient.toLowerCase()) {
          received += event.args.value;
        }
      } else if (receiveSymbol === 'ETH' && log.address.toLowerCase() === WETH.toLowerCase()) {
        const event = decodeEventLog({ abi: [WETH_WITHDRAWAL_EVENT], data: log.data, topics: log.topics });
        if (event.eventName === 'Withdrawal' && event.args.src.toLowerCase() === UNIVERSAL_ROUTER.toLowerCase()) {
          received += event.args.wad;
        }
      }
    } catch {
      continue;
    }
  }
  return received > 0n ? received : undefined;
}

export async function getSepoliaSwapReceiptDetails(
  hash: Hash,
  receiveSymbol: SwapToken,
  recipient: Address,
): Promise<SepoliaSwapReceiptDetails> {
  let receipt: Awaited<ReturnType<typeof publicClient.getTransactionReceipt>>;
  try {
    receipt = await publicClient.getTransactionReceipt({ hash });
  } catch (error) {
    if (error instanceof TransactionNotFoundError) return { status: 'pending' };
    throw error;
  }
  if (receipt.status !== 'success') return { status: 'failed' };

  const [block, actualAmountOut] = await Promise.all([
    publicClient.getBlock({ blockNumber: receipt.blockNumber }),
    Promise.resolve(getReceivedAmount(receipt, receiveSymbol, recipient)),
  ]);
  return {
    status: 'confirmed',
    actualAmountOut,
    confirmedAt: Number(block.timestamp) * 1000,
  };
}

export async function executeSepoliaSwap(
  quote: SepoliaSwapQuote,
  account: Address,
  progress: (value: SwapProgress) => void,
): Promise<Hash> {
  const provider = getProvider();
  const walletClient = createWalletClient({
    account,
    chain: sepolia,
    transport: custom(provider),
  });

  await assertWallet(account);
  if (Date.now() >= quote.expiresAt) {
    throw new AppError('The quote expired. Refresh and review the new minimum received before signing.');
  }

  if (quote.paySymbol === 'USDC') {
    const currentBalance = await publicClient.readContract({
      address: USDC,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [account],
    });
    if (currentBalance < quote.amountIn) throw new AppError('Your Sepolia USDC balance changed. Refresh the quote.');

    const allowanceState = await getAllowanceState(account, quote.amountIn);
    if ((!quote.needsUsdcApproval && allowanceState.needsUsdcApproval) ||
        (!quote.needsPermit2Approval && allowanceState.needsPermit2Approval)) {
      throw new AppError('Your USDC approval changed after quoting. Refresh the quote and review the approval steps again.');
    }
    if (allowanceState.needsUsdcApproval) {
      progress({ stage: 'approval', message: 'Approve the exact USDC amount for Permit2 in MetaMask.' });
      const { request } = await publicClient.simulateContract({
        address: USDC,
        abi: erc20Abi,
        functionName: 'approve',
        args: [PERMIT2, quote.amountIn],
        account,
      });
      const hash = await walletClient.writeContract(request);
      await waitForSuccess(hash, progress, 'USDC approval');
      await assertWallet(account);
    }

    const refreshedAllowance = await publicClient.readContract({
      address: USDC,
      abi: erc20Abi,
      functionName: 'allowance',
      args: [account, PERMIT2],
    });
    if (refreshedAllowance < quote.amountIn) {
      throw new AppError('USDC allowance was not confirmed. Review the approval transaction and retry.');
    }

    const permitAllowance = await publicClient.readContract({
      address: PERMIT2,
      abi: PERMIT2_ABI,
      functionName: 'allowance',
      args: [account, USDC, UNIVERSAL_ROUTER],
    });
    const nowSeconds = Math.floor(Date.now() / 1000);
    const expiration = nowSeconds + 1800;
    if (permitAllowance[0] < quote.amountIn || permitAllowance[1] <= nowSeconds + 300) {
      progress({ stage: 'approval', message: 'Approve the exact USDC amount for the Uniswap router in MetaMask.' });
      const { request } = await publicClient.simulateContract({
        address: PERMIT2,
        abi: PERMIT2_ABI,
        functionName: 'approve',
        args: [USDC, UNIVERSAL_ROUTER, quote.amountIn, expiration],
        account,
      });
      const hash = await walletClient.writeContract(request);
      await waitForSuccess(hash, progress, 'Permit2 router approval');
      await assertWallet(account);
    }
  }

  if (Date.now() >= quote.expiresAt) {
    throw new AppError('The quote expired during approval. Refresh and review a new quote before swapping.');
  }
  await assertWallet(account);
  const call = buildRouterCall(quote);
  progress({ stage: 'swap', message: 'Review and confirm the Sepolia swap in MetaMask.' });
  const { request } = await publicClient.simulateContract({
    address: UNIVERSAL_ROUTER,
    abi: ROUTER_ABI,
    functionName: 'execute',
    args: [call.commands, call.inputs, BigInt(Math.floor(Date.now() / 1000) + 300)],
    account,
    value: call.value,
  });
  const hash = await walletClient.writeContract(request);
  progress({ stage: 'swap-pending', message: 'Swap submitted · waiting for Sepolia confirmation.', hash });
  const receipt = await publicClient.waitForTransactionReceipt({
    hash,
    confirmations: 1,
    timeout: 180_000,
  });
  if (receipt.status !== 'success') {
    progress({ stage: 'failed', message: 'Swap reverted on Sepolia.', hash });
    throw new AppError('The swap transaction reverted. Inspect the Sepolia explorer before retrying.');
  }
  try {
    const details = await getSepoliaSwapReceiptDetails(hash, quote.receiveSymbol, quote.recipient);
    progress({
      stage: 'confirmed',
      message: details.actualAmountOut
        ? 'Swap confirmed on Sepolia.'
        : 'Swap confirmed; exact output details are unavailable. Check the explorer for transfer logs.',
      hash,
      actualAmountOut: details.actualAmountOut,
      confirmedAt: details.confirmedAt,
    });
  } catch {
    progress({
      stage: 'confirmed',
      message: 'Swap confirmed on Sepolia; receipt details could not be loaded. Check the explorer.',
      hash,
    });
  }
  return hash;
}

export function getSwapErrorMessage(error: unknown): string {
  if (error instanceof AppError) return error.message;
  if (error instanceof Error && error.name === 'UserRejectedRequestError') {
    return 'You rejected a MetaMask request. No later swap steps were submitted.';
  }
  if (typeof error === 'object' && error !== null && 'code' in error && error.code === 4001) {
    return 'You rejected a MetaMask request. No later swap steps were submitted.';
  }
  return 'The Sepolia swap could not be completed. Check your network, test-token balances, and transaction status.';
}

export function formatSwapAmount(amount: bigint, symbol: SwapToken): string {
  return formatUnits(amount, getTokenDecimals(symbol));
}

export function formatGasEstimate(gasEstimate: bigint): string {
  return gasEstimate.toLocaleString('en-US');
}

export function getExplorerTransactionUrl(hash: Hash): string {
  return `${sepolia.blockExplorers.default.url}/tx/${hash}`;
}

export function getExplorerAddressUrl(address: Address): string {
  return `${sepolia.blockExplorers.default.url}/address/${address}`;
}
