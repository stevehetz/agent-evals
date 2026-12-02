import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
    cacheComponents: true,
    partialPrefetching: true,
    async redirects() {
        // The first match wins, so the specific ones come before the /p catch-all
        return [
            // Links from before projects (#11) were all InvokeDB's
            { source: '/runs', destination: '/evals/invokedb/runs', permanent: true },
            { source: '/runs/:id', destination: '/evals/invokedb/runs/:id', permanent: true },
            // The repo and its project were agent-evals until 2026-11-29
            { source: '/p/agent-evals', destination: '/evals/agent-console', permanent: true },
            {
                source: '/p/agent-evals/:path*',
                destination: '/evals/agent-console/:path*',
                permanent: true
            },
            { source: '/evals/agent-evals', destination: '/evals/agent-console', permanent: true },
            {
                source: '/evals/agent-evals/:path*',
                destination: '/evals/agent-console/:path*',
                permanent: true
            },
            // A project's Evals tab became Judges (#158)
            {
                source: '/evals/:project/evals',
                destination: '/evals/:project/judges',
                permanent: true
            },
            // Work became the home page and the project pages moved under /evals (#49)
            { source: '/work', destination: '/', permanent: true },
            // Plan with Claude became the Agent panel on Work (#63)
            { source: '/plan', destination: '/', permanent: false },
            { source: '/p', destination: '/evals', permanent: true },
            { source: '/p/:path*', destination: '/evals/:path*', permanent: true }
        ];
    }
};

export default nextConfig;
