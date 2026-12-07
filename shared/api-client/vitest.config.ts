import preset from '@wordplay/config/vitest';
import { defineConfig, mergeConfig } from 'vitest/config';

export default mergeConfig(preset, defineConfig({}));
