import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
    cacheComponents: true,
    partialPrefetching: true,
    // Links from before projects (#11) were all InvokeDB's
    async redirects() {
        return [
            { source: '/runs', destination: '/p/invokedb/runs', permanent: true },
            { source: '/runs/:id', destination: '/p/invokedb/runs/:id', permanent: true }
        ];
    }
};

export default nextConfig;
