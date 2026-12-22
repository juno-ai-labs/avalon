import type { NextConfig } from "next";

// The repository's own agent instructions cover this folder.
const config: NextConfig = { agentRules: false, experimental: { agentUpgrade: false } };

export default config;
