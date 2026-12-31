import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';
import type {
  IgnitionModule,
  NamedArtifactContractDeploymentFuture,
} from '@nomicfoundation/ignition-core';

type AchievementRegistryModule = IgnitionModule<
  'AchievementRegistryModule',
  string,
  { achievementRegistry: NamedArtifactContractDeploymentFuture<'AchievementRegistry'> }
>;

/**
 * Smart Contracts PRD §4.2 role wiring. Every role is granted in the constructor, so the
 * deployer key never holds a role and needs no follow-up transactions:
 * - `admin`, `curator`: governance Safe (≥ 2-of-3).
 * - `attester`: backend relayer address (KMS key).
 * - `revoker`: ops Safe.
 * - `pausers`: ops Safe and one ops hot key.
 * No defaults: a deploy without a parameters file fails instead of using placeholders.
 * See `ignition/parameters/achievement-registry.example.json` and `docs/RUNBOOK.md`.
 */
const achievementRegistryModule: AchievementRegistryModule = buildModule(
  'AchievementRegistryModule',
  (m) => {
    const admin = m.getParameter<string>('admin');
    const curator = m.getParameter<string>('curator');
    const attester = m.getParameter<string>('attester');
    const revoker = m.getParameter<string>('revoker');
    const pausers = m.getParameter<string[]>('pausers');
    const achievementRegistry = m.contract('AchievementRegistry', [
      admin,
      curator,
      attester,
      revoker,
      pausers,
    ]);
    return { achievementRegistry };
  },
);

export default achievementRegistryModule;
