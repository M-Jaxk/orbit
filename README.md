# Problem 2: Orbit Token Swap

Orbit is a responsive token swap demo built with Vite and TypeScript. The swap page supports real ETH↔USDC testnet swaps on Ethereum Sepolia through Uniswap V3. The balances page displays supported on-chain Sepolia assets from the connected wallet.

## Run locally

From the project root, install dependencies and start the Vite development server:

```sh
npm install
npm run dev
```

Open the URL printed by Vite. The main swap page is `/`; the balances page is `/balances/`.

Check TypeScript with `npm run typecheck`.

Create and preview a production build with:

```sh
npm run build
npm run preview
```

## Tech stack

- **Frontend:** semantic HTML, vanilla TypeScript, and custom CSS; no UI framework.
- **Tooling:** Vite 6, TypeScript 5, and npm.
- **Wallet and Ethereum:** `viem` 2 with injected EIP-1193 wallets such as MetaMask; Sepolia-only reads and transactions.
- **Swap routing:** Uniswap V3 Sepolia QuoterV2 and Universal Router, with Permit2 for USDC approvals. Orbit does not deploy its own Solidity contract.
- **Persistence:** browser `localStorage` for Orbit swap history and demo data; no application backend or database.
- **External assets/data:** Switcheo price feed and token icons, plus Google Fonts.


Blockchain: a shared ledger maintained by a network. Here, that’s Ethereum Sepolia, a test network.

Solidity: a programming language for writing smart contracts—programs deployed to and run by Ethereum. 

Web3: apps that interact with blockchains and wallets. 


## Pages and interactions

### Swap (`/`)

- Choose a token to pay and a token to receive with the searchable token picker.
- Connect MetaMask (or another injected EVM wallet) and use Ethereum Sepolia.
- Swap only between Sepolia ETH and Circle's verified Sepolia USDC. Quotes come from Uniswap V3, not the USD price feed.
- Review the estimated output, 0.5% slippage minimum, pool fee tier, approval requirements, and transaction details before signing.
- For USDC input, approve the exact amount to Permit2, then approve Permit2's short-lived exact allowance to the Uniswap router when needed. Each approval and the swap requires its own wallet confirmation.
- Confirm the transaction in the wallet and wait for a Sepolia receipt. Pending transactions have an explorer link and can be checked before retrying.
- **MAX** uses the connected on-chain balance; for ETH it reserves an estimated gas amount.
- Test tokens have no financial value. The app does not support mainnet or an Orbit-owned Solidity contract.

### Balances (`/balances/`)

- Shows the connected wallet's actual Sepolia ETH and verified USDC balances in the summary and asset list.
- Filter the on-chain asset list by token name or symbol.
- Lists native ETH and the verified ERC-20 tokens in `src/shared/token-config.ts`; it does not discover arbitrary tokens or NFTs.
- Reads balances from Sepolia when the wallet connects or changes accounts/networks; it does not use demo holdings for this page.
- Links back to the swap page.

### Transactions (`/transactions/`)

- Lists Orbit swaps saved for the connected wallet, including status, sender, output recipient, exact input, received output when decoded from the receipt, date, and Sepolia Etherscan link.
- Transaction hashes and swap metadata are stored in browser `localStorage`, scoped to the wallet address. Sepolia receipts are used to refresh pending status, confirmation time, and actual output amount.
- This is browser-local history for swaps made through Orbit; it does not index transactions from other apps or devices. Swaps completed before this feature was added are not automatically backfilled.

## Prices, balances, and limitations

- Prices are loaded from [Switcheo's price feed](https://interview.switcheo.com/prices.json). The feed can contain multiple records for one currency; the app uses the record with the latest date.
- The price snapshot may be stale or unavailable. Quotes and portfolio values are indicative only.
- Token icons are loaded from [Switcheo's token-icons repository](https://github.com/Switcheo/token-icons/tree/main/tokens), using the token symbol as the SVG filename. The app remains usable if an icon is missing.
- Initial demo balances are defined in `src/shared/balance.service.ts` and persist in browser local storage under `orbit-demo-balances-v1`. They are separate from wallet balances; on-chain swaps do not change these demo holdings.
- Orbit swap history is saved separately per wallet in browser local storage; the on-chain Sepolia receipt remains the source of truth for confirmation and received amount.
- To reset the demo balances, clear the `orbit-demo-balances-v1` entry from local storage for this site. The initial balances will be restored on reload.

## Blockchain and Web3 implementation plan

The approved demo scope is Sepolia-only and uses an existing Uniswap V3 route. The app has an executable quote, exact approvals when needed, wallet-signed testnet transactions, and receipt tracking. It does not deploy or use an Orbit-owned Solidity contract.

### What you need and the complete wallet flow

To try it, open the app in a browser with MetaMask installed, connect the wallet, and switch MetaMask to **Ethereum Sepolia**. You need Sepolia ETH for gas and for ETH→USDC swaps; to swap USDC→ETH, you also need Circle Sepolia USDC, available from the [Circle faucet](https://faucet.circle.com/). The app requests the public account from the wallet on connect; you do not need to type or send your wallet address, and the app never asks for a seed phrase or private key.

1. Connect the wallet. The app reads the active public account, verifies chain ID `11155111`, and displays on-chain Sepolia ETH and USDC balances.
2. Select ETH or USDC, enter an amount, and request a read-only Uniswap V3 quote. No funds move at this stage.
3. Review the estimated output, selected pool fee tier, 0.5% minimum received, and quote expiry. MetaMask shows the final network fee before each signature.
4. For a USDC input, if allowances are missing, confirm the exact ERC-20 approval to Permit2 and the exact, 30-minute Permit2 allowance to the Uniswap router as separate MetaMask transactions. Existing sufficient allowances skip their corresponding approval.
5. Confirm the swap in MetaMask. ETH input is wrapped to WETH within the router call; USDC output/input uses the configured Permit2 route, and WETH is unwrapped for an ETH output. **The next swap only** sends its output to `0xE80F7E6426438653498Ed249c1a4b5B35746ad1e`; the connected wallet remains the sender and pays gas. The destination is displayed in the quote and review. After the swap is submitted, later swaps send output back to the connected wallet.
6. Follow the Sepolia explorer link until the transaction confirms. A pending transaction blocks another swap and can be checked in the app, including after reload. The wallet balances refresh after confirmation.

This flow uses valueless test assets only. Never switch to mainnet to use this demo.

### Recommended architecture and tooling

- Keep the existing Vite and TypeScript UI. Add a small Web3 service layer for wallet state, chain reads, quotes, and transaction tracking; page controllers should call these services rather than access a wallet provider directly.
- Use a maintained EVM client such as `viem` for typed reads, simulations, and transaction preparation. Add a wallet connection library only if the supported wallet list or connection UX requires it; never handle private keys in app code.
- Use Foundry (`forge` and `anvil`) for Solidity development, local-chain tests, and deployment scripts if Orbit-owned contracts are approved. Keep contract sources and tests in a separate `contracts/` project so the frontend build remains independent.
- Start with one EVM testnet and a short allowlist of verified ERC-20 addresses. The current demo symbols and price feed are not proof that corresponding EVM tokens exist; configure chain ID, address, decimals, and explorer URL explicitly.
- **Default swap approach:** integrate a reputable router or aggregator rather than create a new exchange contract. Build and deploy Solidity only when a defined product requirement cannot be met by an existing route. A custom contract requires a separate protocol design and security review.
- Keep RPC endpoints and chain configuration environment-specific. Public client configuration may be shipped to the browser; provider credentials, deployment keys, and signing secrets must not be.

### Functional requirements

1. **Network and wallet**
   - Let a user connect and disconnect a supported EVM wallet, and show the active account and network.
   - Support only explicitly configured chain IDs. Detect an unsupported or changed network and ask the user to switch before enabling a swap.
   - Treat the wallet as the signing authority. Never request, store, or transmit a seed phrase or private key.
2. **Assets, balances, and quotes**
   - Configure supported tokens by chain ID, contract address, decimals, and display metadata; do not identify on-chain assets by ticker alone.
   - Read token balances from the connected account and chain. Keep demo/local-storage balances clearly separate from wallet balances.
   - Obtain an executable route and quote from the chosen swap source (an established router/aggregator or, only if separately approved, Orbit's own contracts). Do not use the current USD price feed as an executable swap quote.
   - Show the route, estimated output, minimum output after slippage, price impact when available, network fee estimate, quote expiry, and any approval requirement before the user signs.
3. **Approval and swap**
   - Request an ERC-20 allowance only when needed and for the selected token, spender, and amount. Explain approval as a separate wallet transaction; support permit-style approvals only when the token and route reliably support them.
   - Simulate or estimate the transaction before requesting a signature. Revalidate the quote and chain/account immediately before submission.
   - Require explicit user confirmation in the wallet for every approval and swap. Display pending, confirmed, failed, and replaced/dropped states, including a transaction link for the active chain.
   - Update balances from chain data after confirmation; never optimistically treat a submitted transaction as a completed swap.
4. **Errors and recovery**
   - Handle rejected signatures, insufficient funds, stale quotes, failed simulation, RPC/provider errors, chain changes, transaction reverts, and delayed confirmations with actionable, non-misleading status.
   - Allow users to retry a quote or inspect a submitted transaction without accidentally submitting a duplicate.
5. **Contracts (conditional)**
   - Prefer integrating a well-established swap router/aggregator over deploying a new exchange contract.
   - If Orbit-owned Solidity contracts are chosen, specify supported tokens and routes, fees, slippage/deadline protections, access control, pause/recovery behavior, and upgrade policy before implementation. Events must support transaction tracking. Contract behavior must be independently tested and reviewed before any real-asset deployment.

### Non-functional requirements

- **Security:** Never custody user keys or funds. Use a maintained wallet/provider integration and audited dependencies; validate chain IDs, addresses, decimals, spender addresses, calldata source, and transaction parameters. Do not rely on client-side checks as contract security controls. Protect against reentrancy, unauthorized access, unsafe token behavior, stale/oracle-manipulated prices, and approval overreach as applicable to the selected design.
- **Correctness:** Use integer/base-unit arithmetic for token amounts and contract interactions; do not use JavaScript floating-point values to construct transaction amounts. Handle token decimal differences, rounding, and minimum-output bounds explicitly.
- **Reliability:** Treat RPC, quote, and wallet services as fallible. Use bounded timeouts, clear recoverable errors, and chain-derived transaction state. Never show success before the transaction is confirmed.
- **Privacy:** Request only wallet information needed for the active feature, explain wallet interactions, and do not send account data to analytics or third parties without disclosure and consent.
- **Usability and accessibility:** Preserve responsive layout, keyboard access, semantic controls, and screen-reader status announcements. Clearly distinguish estimates, approvals, signatures, submitted transactions, and confirmed outcomes.
- **Performance:** Keep wallet and chain integrations isolated so the app remains usable for browsing when no wallet is connected. Avoid blocking the UI while quotes or transactions are pending.
- **Maintainability:** Keep chain/token configuration explicit and environment-specific. Separate wallet, RPC, quote, transaction, and UI responsibilities; use typed interfaces and deterministic tests. Keep secrets and deployment credentials out of the browser and repository.
- **Verification:** Test against local-chain fixtures and public testnets before production. Require contract security review/audit and a documented deployment/incident plan before enabling real assets.

### Phased implementation

#### Phase 0 — Product and protocol decisions (approved demo scope)

**Purpose:** a job-application demo that demonstrates wallet connection and a testnet swap flow. This is not a production exchange or a way to handle real funds.

**Decisions**

- **Network:** Ethereum Sepolia only for the first implementation (chain ID `11155111`; explorer: `https://sepolia.etherscan.io`). Anvil/local-chain fixtures may be used for automated tests. Mainnet and other production networks are out of scope.
- **Wallet:** browser-injected EVM wallets only. The wallet owns signing; Orbit must never ask for or handle seed phrases or private keys.
- **Swap execution:** use an established router or aggregator if it supports the selected Sepolia test tokens. Do not build an Orbit-owned swap contract or deploy a custom AMM for this demo. Solidity contract development is explicitly out of scope unless the project scope is changed and separately reviewed.
- **Assets:** only verified Sepolia test ERC-20 contracts. The initial allowlist contains Circle-issued USDC: `0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238`, 6 decimals, verified against [Circle's USDC contract-address list](https://developers.circle.com/stablecoins/usdc-contract-addresses.md). Test USDC can be requested from the [Circle faucet](https://faucet.circle.com/); testnet USDC has no financial value. Do not infer contract addresses from the existing demo symbols.
- **Approvals:** no unlimited approvals. Request only the allowance required for the reviewed swap, and require a separate explicit wallet confirmation when an approval transaction is needed.
- **Slippage:** fixed at 0.5% for this demo; the minimum received is shown before signing.
- **Fees and custody:** Orbit charges no protocol fee and does not custody funds. The user pays testnet gas from their wallet.
- **Secrets/configuration:** no private keys or deployment credentials in the browser or repository. Keep chain/token configuration explicit; do not embed provider credentials in client code.

**Target architecture**

1. The existing Vite UI calls typed Web3 services; UI controllers do not call the wallet provider directly.
2. A wallet adapter handles injected-provider connect/disconnect and account/chain events.
3. Read services fetch Sepolia balances and chain data. A separate route adapter obtains executable quotes and transaction data from the selected provider.
4. A transaction service validates chain, token, spender, and quote details, requests simulation/estimation, then asks the wallet to sign. It tracks receipts and refreshes balances only after confirmation.
5. The current public USD price feed remains display-only and is never treated as an executable swap quote.

**Threat model and required controls**

- **Wrong chain or counterfeit token:** enforce Sepolia chain ID and a reviewed token-address allowlist; display token identity from the allowlist, not ticker alone.
- **Malicious or malformed route/calldata/spender:** select a documented provider, validate returned chain/token/spender values against configuration, simulate before signing, and show the transaction summary. Do not submit a route that cannot be validated.
- **Stale quote or adverse price movement:** enforce quote expiry and minimum output/slippage bounds; refresh and require review when relevant values change.
- **Compromised or misleading wallet/RPC/provider:** treat provider responses as untrusted, make no success claim before a confirmed receipt, and clearly link to the Sepolia explorer.
- **User confusion or accidental real-fund use:** label the feature testnet-only, block unsupported chains, never switch silently, and never request mainnet transactions.
- **Privacy and credential exposure:** do not collect private keys, seed phrases, or unnecessary account data; keep secrets out of browser configuration and avoid sending wallet data to analytics.

**Network and release matrix**

| Environment | Chain | Use | Real assets |
| --- | --- | --- | --- |
| Local development | Anvil (chain ID `31337`) | Automated tests and isolated development fixtures | No |
| Demo testnet | Ethereum Sepolia (chain ID `11155111`) | Wallet, balance, route, and test transaction demo | No |
| Production | Not configured | Not part of this job-application demo | No |

**Route selected:** Uniswap V3 QuoterV2 and Universal Router deployments on Sepolia, verified against [Uniswap's deployment documentation](https://developers.uniswap.org/docs/protocols/v3/deployments/v3-ethereum-deployments). The initial route is restricted to Sepolia ETH/WETH and the allowlisted USDC. WETH is `0xfff9976782d46cc05630d1f6ebab18b2324d6b14`, QuoterV2 is `0xEd1f6473345F45b75F8179591dd5bA1888cf2FB3`, Universal Router is `0x3A9D48AB9751398BbFa63ad67599Bb04e4BdF98b`, and Permit2 is `0x000000000022D473030F116dDEE9F6B43aC78BA3`. These addresses are testnet configuration, not user-provided or inferred from token tickers.

**Exit criteria:** scope, wallet/network, execution approach, threat controls, environment matrix, initial USDC allowlist, and route provider are selected. Phase 0 is complete.

#### Phase 1 — Web3 foundations and read-only wallet

- Add a maintained EVM client and wallet connection flow; isolate it behind typed wallet/network services rather than wiring provider calls into page controllers. **Implemented with `viem` and a shared wallet service/UI.**
- Add chain/token configuration and handle connect, disconnect, account changes, and chain changes. **Sepolia-only injected-wallet connection and account/network event handling are implemented.**
- Read native currency and ERC-20 balances for the connected account. **Sepolia native test-ETH and USDC balances are implemented.** The app checks that the contract reports the configured 6 decimals. Keep the existing demo mode available and label it as such.
- **Exit criteria:** supported wallets and chains are detected correctly; account/network changes refresh state; reads are separated from transaction signing.
- **Phase 1 status:** implemented for the Sepolia native asset and allowlisted USDC. The wallet read service stays separate from the swap transaction service. Additional ERC-20 assets require verified Sepolia contract addresses and decimals.

#### Phase 2 — On-chain quote and transaction preview (implemented)

- Query Uniswap V3 QuoterV2 across configured fee tiers for ETH/WETH↔USDC; use integer base-unit arithmetic and reject unsupported token pairs, wrong chains, stale quotes, and insufficient balances.
- Show the selected pool fee tier, quote, 0.5% minimum received, two-minute expiry, and route gas estimate. MetaMask estimates each transaction's final network fee.
- **Status:** implemented in `src/features/swap/onchain-swap.service.ts` and the swap review dialog. Price impact is not currently displayed.

#### Phase 3 — Approval and testnet swaps (implemented)

- For USDC input, check ERC-20 and Permit2 allowances and request only exact-amount approvals with a limited Permit2 expiration. Simulate approval and router calls before asking the wallet to sign.
- Submit ETH→USDC or USDC→ETH via the Sepolia Universal Router after review; refresh wallet balances after a confirmed receipt.
- Track transaction hashes and receipts, show explorer links, and preserve unresolved pending hashes per wallet account so the user can check status before retrying.
- Orbit-owned contracts are not selected for this demo. If that decision changes, stop and complete a separate protocol design and security review before implementing or deploying Solidity.
- **Status:** implemented for Sepolia testnet only. Do not treat this demo as audited or production-ready.

#### Phase 4 — Security, UX, and production readiness

- Complete contract and integration security reviews, resolve findings, and verify deployment bytecode, addresses, ownership/admin controls, and emergency procedures.
- Test wallet rejection, chain/account changes, RPC outages, stale quotes, insufficient funds/allowance, adverse price movement, and confirmation delays.
- Add monitoring and transaction/error diagnostics that do not expose secrets; publish supported-chain/token information and user-facing risk disclosures.
- **Exit criteria:** review findings are closed or explicitly accepted, release/deployment and rollback plans are approved, and production configuration is independently verified.

#### Phase 5 — Controlled production rollout

- **Out of scope for the job-application demo.** Do not enable production chains or real assets. A future production effort requires a new scope decision, independent security review, operational ownership, incident response, and staged rollout plan.

## Code layout

- `index.html` and `style.css`: swap page markup and shared styling.
- `src/features/swap/`: swap page route, controller, price/swap services, token picker, and swap validation.
- `src/features/balances/`: balances page markup, route, and controller. Vite maps this page to `/balances/`.
- `src/features/transactions/`: browser-local Orbit swap history page and persistence service. Vite maps it to `/transactions/`.
- `src/shared/`: DOM, formatting, token icons, and demo balance persistence used by both features.
- `src/shared/wallet.service.ts` and `src/shared/wallet-ui.ts`: injected-wallet connection, Sepolia checks, read-only native balance, and shared wallet UI. The service does not submit transactions.
- `src/shared/token-config.ts`: verified Sepolia ERC-20 read allowlist, beginning with Circle-issued USDC.
- `src/features/swap/onchain-swap.service.ts`: Uniswap V3 Sepolia quote discovery, approval checks, router simulation/signing, and receipt tracking.
- `src/errors/`: user-facing errors and toast handling.
- `src/types/`: shared TypeScript declarations for prices, balances, selections, and quotes.
- `vite.config.js`: Vite multi-page build configuration.

## Flow Chart
![Execution flow](./flowchart.png)
