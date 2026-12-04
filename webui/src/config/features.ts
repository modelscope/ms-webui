// Copyright (c) ModelScope Contributors. All rights reserved.

import type { ModuleKey } from '@/theme/modules';

/** Feature flags. The single place to trim the UI per delivery (single-tenant / multi-tenant / inference-only) instead of scattering ifs across pages. Once the backend lands, this can be fetched from /api/features at startup with no page changes. */
export interface FeatureFlags {
  /** Which modules appear in the sidebar; order still comes from MODULE_ORDER */
  modules: ModuleKey[];
  /** Enable multi-model side-by-side comparison on the chat page */
  chatCompare: boolean;
  /** Show the yaml/code two-way sync panel on the orchestration page */
  workflowCodeSync: boolean;
}

export const features: FeatureFlags = {
  modules: ['chat', 'train', 'eval', 'export', 'deploy', 'workflow', 'research', 'scripts', 'plugins'],
  chatCompare: true,
  workflowCodeSync: true,
};
