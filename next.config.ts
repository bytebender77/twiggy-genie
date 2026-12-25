import type { NextConfig } from 'next';

const config: NextConfig = {
  // Database drivers load files at runtime, so they must not be bundled.
  serverExternalPackages: ['@electric-sql/pglite', 'pg'],
  // The Desktop folder above this project is also a git repo; pin the root.
  turbopack: { root: import.meta.dirname },
  poweredByHeader: false,
  agentRules: false,
};

export default config;
