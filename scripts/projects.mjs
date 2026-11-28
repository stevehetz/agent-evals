#!/usr/bin/env node
// Lists and adds projects (lib/projects.mjs, the `projects` table).
//
//   node scripts/projects.mjs list
//   node scripts/projects.mjs add <slug> --repo owner/name --workflows implement,review
//        [--name "Name"] [--description "…"] [--agent-pr-label agent-pr]
//        [--ci ci] [--deploy cd] [--e2e e2e] [--dry-run]
//
// A new project is collected on the next `npm run collect`. Change or turn off a project
// (active = 0) in its row in InvokeDB.

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { InvokeDB } from '../lib/invokedb.mjs';
import { project_settings } from '../lib/projects.mjs';
import { TABLE } from '../lib/schema.mjs';

const env_file = fileURLToPath(new URL('../.env.local', import.meta.url));
if (existsSync(env_file)) process.loadEnvFile(env_file);

const [command, slug, ...rest] = process.argv.slice(2);
const opt = name => {
    const at = rest.indexOf(name);
    return at >= 0 ? rest[at + 1] : undefined;
};

const db = new InvokeDB();
const rows = await db.query_all(TABLE.projects);

if (command === 'list' || !command) {
    if (!rows.length) console.log('No projects yet.');
    for (const r of rows) {
        const off = Number(r.active) === 0 ? ' (off)' : '';
        console.log(`${r.project}${off}  ${r.repo}  workflows: ${r.agent_workflows}`);
    }
} else if (command === 'add') {
    const row = {
        project: slug,
        name: opt('--name') || slug,
        repo: opt('--repo'),
        description: opt('--description') || '',
        agent_workflows: opt('--workflows'),
        agent_pr_label: opt('--agent-pr-label') || '',
        ci_workflow: opt('--ci') || '',
        deploy_workflow: opt('--deploy') || '',
        e2e_workflow: opt('--e2e') || '',
        active: 1
    };
    let settings;
    try {
        settings = project_settings(row);
    } catch (e) {
        console.error(e.message);
        process.exit(1);
    }
    if (rows.some(r => r.project === settings.project)) {
        console.error(`${settings.project} exists already; change its row in InvokeDB`);
        process.exit(1);
    }
    const clean = { ...row, agent_workflows: settings.agent_workflows.join(',') };
    if (rest.includes('--dry-run')) {
        console.log('Would add', clean);
    } else {
        await db.insert(TABLE.projects, [clean]);
        console.log(`Added ${settings.project} (${settings.repo}); run npm run collect`);
    }
} else {
    console.error('usage: node scripts/projects.mjs list | add <slug> --repo owner/name --workflows a,b');
    process.exit(1);
}
