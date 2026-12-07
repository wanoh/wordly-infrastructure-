import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';
import type {
  IgnitionModule,
  NamedArtifactContractDeploymentFuture,
} from '@nomicfoundation/ignition-core';

type WalletProofModule = IgnitionModule<
  'WalletProofModule',
  string,
  { walletProof: NamedArtifactContractDeploymentFuture<'WalletProof'> }
>;

/** Smart Contracts PRD §4.1: stateless, no constructor arguments, no roles to wire. */
const walletProofModule: WalletProofModule = buildModule('WalletProofModule', (m) => {
  const walletProof = m.contract('WalletProof');
  return { walletProof };
});

export default walletProofModule;
