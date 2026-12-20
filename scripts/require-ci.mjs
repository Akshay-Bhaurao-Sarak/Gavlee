import { setTimeout as sleep } from 'node:timers/promises';

const sha = process.env.RAILWAY_GIT_COMMIT_SHA;
if (!/^[a-f0-9]{40}$/.test(sha ?? '') || process.env.RAILWAY_GIT_BRANCH !== 'main') {
  throw new Error('Deployment requires a GitHub commit from main.');
}

const url = new URL('https://api.github.com/repos/Akshay-Bhaurao-Sarak/Gavlee/actions/workflows/ci.yml/runs');
url.search = new URLSearchParams({ event: 'push', branch: 'main', head_sha: sha });

for (let attempt = 0; ; attempt++) {
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error('Cannot verify CI. GitHub returned ' + response.status);
  const { workflow_runs: runs } = await response.json();
  const run = runs.find(r => r.head_sha === sha && r.event === 'push' && r.head_branch === 'main');
  if (run?.status === 'completed') {
    if (run.conclusion !== 'success') throw new Error('Deployment blocked. CI result is ' + run.conclusion);
    console.log('CI passed for', sha);
    break;
  }
  if (attempt >= 20) throw new Error('Deployment blocked. CI did not finish in time.');
  console.log('Waiting for CI on', sha);
  await sleep(15000);
}
