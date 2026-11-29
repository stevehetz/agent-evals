// pm2 config for the bridge on the Mac mini (#43): `pm2 start bridge/ecosystem.config.cjs`
// from the repo root, then `pm2 save`. Settings come from bridge/.env (see bridge/README.md).
module.exports = {
    apps: [
        {
            name: 'console-bridge',
            script: 'bridge/server.mjs',
            cwd: __dirname + '/..',
            autorestart: true,
            max_restarts: 10,
            time: true
        }
    ]
};
