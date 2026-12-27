// Netlify build step: writes version.json so installed apps can tell when a newer version is live.
import { writeFileSync } from 'node:fs';
const v = [process.env.COMMIT_REF || 'local', process.env.DEPLOY_ID || Date.now()].join('-').slice(0, 60);
writeFileSync('version.json', JSON.stringify({ v, builtAt: new Date().toISOString() }) + '\n');
console.log('version.json', v);
