import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
    cacheComponents: true,
    partialPrefetching: true,
    async redirects() {
        return [
            // Links from before projects (#11) were all InvokeDB's
            { source: '/runs', destination: '/p/invokedb/runs', permanent: true },
            { source: '/runs/:id', destination: '/p/invokedb/runs/:id', permanent: true },
            // The repo and its project were agent-evals until 2026-11-29
            { source: '/p/agent-evals', destination: '/p/agent-console', permanent: true },
            {
                source: '/p/agent-evals/:path*',
                destination: '/p/agent-console/:path*',
                permanent: true
            }
        ];
    }
};

export default nextConfig;
