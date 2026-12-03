import hardhatToolboxViem from '@nomicfoundation/hardhat-toolbox-viem';
import { configVariable, defineConfig } from 'hardhat/config';
import { EVM_VERSION, SOLC_VERSION } from './compiler.ts';

/**
 * Smart Contracts PRD §1–2. Docs checked 2026-12-03: hardhat.org/docs (configuration,
 * verification, multichain) and docs.celo.org (network, verification).
 *
 * - Solidity pinned. `evmVersion: cancun`: Celo (OP Stack L2 since March 2025) supports
 *   Ethereum's opcodes; Celo docs name no fork, so we stay one fork behind latest.
 * - `chainType: generic` for Celo: Hardhat's default; Celo's CIP-64 fee-currency txs are
 *   not modelled by the `op` chain type. See DECISIONS_LOG M1-7.
 * - Secrets via `configVariable` (env or `hardhat keystore`), resolved lazily: tests never
 *   need them.
 */
const compiler = {
  version: SOLC_VERSION,
  settings: {
    evmVersion: EVM_VERSION,
    optimizer: { enabled: true, runs: 200 },
  },
};

export default defineConfig({
  plugins: [hardhatToolboxViem],
  solidity: {
    // Identical profiles so local builds, tests and verified deployments match bytecode.
    profiles: { default: compiler, production: compiler },
  },
  networks: {
    hardhat: { type: 'edr-simulated', chainType: 'generic' },
    celoSepolia: {
      type: 'http',
      chainType: 'generic',
      chainId: 11142220,
      url: configVariable('CELO_SEPOLIA_RPC_URL', {
        default: 'https://forno.celo-sepolia.celo-testnet.org',
      }),
      accounts: [configVariable('CELO_SEPOLIA_DEPLOYER_PRIVATE_KEY')],
    },
    celo: {
      type: 'http',
      chainType: 'generic',
      chainId: 42220,
      url: configVariable('CELO_RPC_URL', { default: 'https://forno.celo.org' }),
      accounts: [configVariable('CELO_DEPLOYER_PRIVATE_KEY')],
    },
  },
  chainDescriptors: {
    42220: {
      name: 'Celo',
      blockExplorers: {
        etherscan: {
          name: 'Celoscan',
          url: 'https://celoscan.io',
          apiUrl: 'https://api.etherscan.io/v2/api',
        },
        blockscout: {
          name: 'Celo Blockscout',
          url: 'https://celo.blockscout.com',
          apiUrl: 'https://celo.blockscout.com/api',
        },
      },
    },
    11142220: {
      name: 'Celo Sepolia',
      blockExplorers: {
        etherscan: {
          name: 'Celoscan Sepolia',
          url: 'https://sepolia.celoscan.io',
          apiUrl: 'https://api.etherscan.io/v2/api',
        },
        blockscout: {
          name: 'Celo Sepolia Blockscout',
          url: 'https://celo-sepolia.blockscout.com',
          apiUrl: 'https://celo-sepolia.blockscout.com/api',
        },
      },
    },
  },
  verify: {
    // Etherscan v2: one key for all chains (Celoscan included). Blockscout needs none.
    etherscan: { apiKey: configVariable('ETHERSCAN_API_KEY') },
  },
});
