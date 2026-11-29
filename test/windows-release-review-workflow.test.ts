import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const root = join(import.meta.dirname, '..', '..');
const workflowPath = join(root, '.github', 'workflows', 'windows-release-review.yml');

const SCREENSHOTS = [
  '01-controller.png',
  '02-display.png',
  '03-high-hand-setup-saved.png',
  '04-pin-modal.png',
] as const;

test('windows release review workflow matches the contract', () => {
  const yaml = readFileSync(workflowPath, 'utf8');
  assert.match(yaml, /^name: windows-release-review\n\non:\n  workflow_dispatch:\n/);
  assert.doesNotMatch(yaml, /pull_request|pull_request_target|workflow_call|workflow_run|schedule:|\n {2}push:/);
  assert.doesNotMatch(yaml, /git push|gh release|browser_download_url|electron-builder|upload-release-asset|location-trusted/);
  assert.doesNotMatch(yaml, /(^|\n)\s*environment\s*:/);
  assert.match(yaml, /^permissions: \{\}\n/m);

  const head = yaml.slice(0, yaml.indexOf('\njobs:\n'));
  assert.match(head, /^concurrency:\n {2}group: windows-release-review-\$\{\{ inputs\.release_id \}\}\n {2}cancel-in-progress: false\n/m);
  assert.doesNotMatch(head, /github\.token|secrets\.|^\s*env:/m);

  const inputs = head.slice(head.indexOf('\n    inputs:\n'));
  for (const name of ['release_id', 'expected_sha256', 'expected_target']) {
    const block = inputBlock(inputs, name);
    assert.match(block, /required:\s*true/, name);
    assert.match(block, /type:\s*string/, name);
  }
  const asset = inputBlock(inputs, 'asset_name');
  assert.match(asset, /required:\s*false/);
  assert.match(asset, /default:\s*theClockPoker-windows-x64\.exe/);

  const jobs = workflowJobs(yaml);
  assert.deepEqual(Object.keys(jobs).sort(), ['fetch', 'review']);
  const fetch = jobs.fetch ?? '';
  const review = jobs.review ?? '';

  assert.match(fetch, /\n {4}if: github\.ref == 'refs\/heads\/main'\n/);
  assert.match(review, /\n {4}if: github\.ref == 'refs\/heads\/main'\n/);
  assert.match(fetch, /runs-on:\s*ubuntu-latest/);
  assert.match(review, /runs-on:\s*windows-latest/);
  assert.match(fetch, /timeout-minutes:\s*10/);
  assert.match(review, /timeout-minutes:\s*45/);
  assert.match(review, /needs:\s*fetch/);
  assert.deepEqual(permissionKeys(fetch), ['contents']);
  assert.match(permissionBlock(fetch), /contents:\s*write\s*$/m);
  assert.equal((fetch.match(/contents:\s*write/g) ?? []).length, 1);
  assert.equal((yaml.match(/contents:\s*write/g) ?? []).length, 1);
  assert.equal((review.match(/contents:\s*write/g) ?? []).length, 0);
  assert.doesNotMatch(head, /contents:\s*write/);
  assert.deepEqual(permissionKeys(review), ['contents']);
  assert.match(permissionBlock(review), /contents:\s*read\s*$/m);
  assert.doesNotMatch(beforeSteps(fetch), /\n {4}env:/);
  assert.doesNotMatch(beforeSteps(review), /\n {4}env:/);
  assert.doesNotMatch(fetch, /actions\/checkout|\bnpm\b|\bnpx\b|\bnode\b/);
  assert.doesNotMatch(review, /github\.token|secrets\./);

  const fetchSteps = jobSteps(fetch);
  const reviewSteps = jobSteps(review);
  assert.equal(fetchSteps[0]?.name, 'Check input formats');
  assert.doesNotMatch(fetchSteps[0]?.run ?? '', /gh |curl|https?:|npm |node /);
  assert.doesNotMatch(fetchSteps[0]?.text ?? '', /GH_TOKEN|github\.token/);

  const getSteps = fetchSteps.filter((step) => /\bgh api\b|\bcurl\b/.test(step.run));
  assert.equal(getSteps.length, 1);
  assert.match(getSteps[0]?.run ?? '', /gh api --method GET/);
  assert.match(getSteps[0]?.run ?? '', /curl --fail --silent --show-error --location/);
  assert.deepEqual([...(getSteps[0]?.run ?? '').matchAll(/--method\s+(\S+)/g)].map((match) => match[1]), ['GET', 'GET']);
  const ghGets = (fetch.match(/gh api --method GET/g) ?? []).length;
  const curlGets = (fetch.match(/^\s*curl --fail --silent --show-error --location/gm) ?? []).length;
  assert.equal(ghGets, 2);
  assert.equal(curlGets, 2);
  assert.equal(ghGets + curlGets, 4);
  assert.equal((fetch.match(/\bgh api\b/g) ?? []).length, 2);
  assert.match(fetch, /gh api --method GET "\/repos\/\$\{REPO\}\/contents\/package\.json\?ref=\$\{EXPECTED_TARGET\}"/);
  assert.doesNotMatch(fetch, /\/repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/contents\/package\.json/);
  assert.equal(fetch.includes("version=$(jq -r '.content' \"$pkg_json\" | tr -d '\\r\\n' | base64 -d | jq -r '.version')"), true);
  assert.doesNotMatch(yaml, /inputs\.version/);
  assert.equal(fetch.includes("printf '%s' \"$version\" | grep -Eq '^[0-9]+\\.[0-9]+\\.[0-9]+$'"), true);
  assert.equal(fetch.includes('tag_version=${tag#v}'), true);
  assert.match(fetch, /if \[ "\$tag_version" != "\$version" \]; then\n\s*echo 'tag_name does not match package\.json version' >&2\n\s*exit 1/);
  assert.match(fetch, /version:\s*\$\{\{\s*steps\.draft\.outputs\.version\s*\}\}/);
  assert.match(getSteps[0]?.env ?? '', /GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
  for (const step of fetchSteps) {
    const mentionsToken = /github\.token|secrets\.GITHUB_TOKEN|GH_TOKEN:/.test(step.text);
    if (mentionsToken) assert.equal(step, getSteps[0]);
    assert.doesNotMatch(step.run, /github\.token|secrets\.GITHUB_TOKEN/);
  }
  assert.doesNotMatch(yaml, /secrets\.(?!GITHUB_TOKEN\b)/);
  for (const body of runBodies(yaml)) {
    assert.doesNotMatch(body, /\$\{\{\s*inputs\./);
    assert.doesNotMatch(body, /\$\{\{\s*github\.event\.inputs\./);
  }
  const methods = [...yaml.matchAll(/--method\s+(\S+)/g)].map((match) => match[1]);
  assert.deepEqual(methods, ['GET', 'GET']);
  assert.doesNotMatch(yaml, /(^|\s)-X(\s|$)/);
  assert.doesNotMatch(yaml, /(^|\s)-[fF](\s|$)/);
  assert.doesNotMatch(yaml, /\b(POST|PUT|PATCH|DELETE)\b/);

  assert.match(fetch, /sha256sum/);
  assert.match(fetch, /SHA256SUMS/);
  assert.match(fetch, /name:\s*draft-installer-\$\{\{\s*inputs\.release_id\s*\}\}/);
  assert.match(fetch, /retention-days:\s*3/);

  const checkout = reviewSteps.find((step) => step.uses.includes('actions/checkout'));
  assert.ok(checkout);
  assert.match(checkout?.text ?? '', /persist-credentials:\s*false/);
  assert.match(checkout?.text ?? '', /ref:\s*\$\{\{\s*inputs\.expected_target\s*\}\}/);
  assert.match(review, /actions\/setup-node@[0-9a-f]{40}/);
  assert.match(review, /node-version:\s*22/);
  const setupNode = reviewSteps.find((step) => step.uses.includes('actions/setup-node'));
  assert.match(setupNode?.text ?? '', /cache:\s*''/);
  assert.match(review, /npm ci --ignore-scripts/);
  assert.match(review, /npx playwright install chromium/);
  assert.match(review, /npm run test:e2e:packaged/);
  assert.doesNotMatch(review, /npm run build|electron-builder-run/);
  assert.match(review, /THECLOCKPOKER_E2E_RELEASE_REVIEW/);
  assert.match(review, /THECLOCKPOKER_E2E_EXECUTABLE/);
  assert.match(review, /Get-AuthenticodeSignature/);
  assert.match(review, /GITHUB_STEP_SUMMARY/);
  const authenticode = reviewSteps.find((step) => step.run.includes('Get-AuthenticodeSignature'));
  assert.ok(authenticode);
  assert.doesNotMatch(authenticode?.run ?? '', /NotSigned/);
  const install = reviewSteps.find((step) => step.name === 'Install silently');
  assert.match(install?.run ?? '', /Remove-Item Env:GITHUB_TOKEN/);
  assert.match(install?.run ?? '', /Remove-Item Env:GH_TOKEN/);
  assert.match(install?.run ?? '', /Start-Process -FilePath \$exe -ArgumentList '\/S' -Wait -PassThru/);
  const resolve = reviewSteps.find((step) => step.name === 'Resolve the installed executable');
  assert.ok(resolve);
  const resolved = resolve?.run ?? '';
  assert.match(resolve?.env ?? '', /RELEASE_VERSION:\s*\$\{\{\s*needs\.fetch\.outputs\.version\s*\}\}/);
  assert.doesNotMatch(resolved, /\$\{\{/);
  assert.match(resolved, /if \(\$displayName -ceq "theClockPoker \$version" -or \$displayName -ceq 'theClockPoker'\)/);
  assert.match(resolved, /\$displayName -ceq "theClockPoker \$version"/);
  assert.match(resolved, /\$displayName -ceq 'theClockPoker'/);
  assert.doesNotMatch(resolved, /\$displayName\s+-eq\b|DisplayName\s+-eq\b/);
  assert.match(resolved, /if \(-not \$displayName\.StartsWith\('theClockPoker'\)\) \{ continue \}/);
  assert.doesNotMatch(resolved, /DisplayName[^\n]*-like|DisplayName[^\n]*-match|-like[^\n]*DisplayName|-match[^\n]*DisplayName/);
  assert.doesNotMatch(resolved, /\$displayName\s+-like|\$displayName\s+-match/);
  assert.match(resolved, /if \(\$chosen\.Count -ne 1\) \{\n\s*Write-ClockPrefix\b/);
  assert.match(resolved, /\[string\]\$entry\.DisplayVersion -ne \$version/);
  assert.match(resolved, /DisplayVersion: absent/);
  const hkcuAt = resolved.indexOf("Add-ClockMatches 'HKCU'");
  const hklmAt = resolved.indexOf("Add-ClockMatches 'HKLM'");
  const countAt = resolved.indexOf('if ($chosen.Count -ne 1)');
  assert.ok(hkcuAt >= 0 && hklmAt > hkcuAt && countAt > hklmAt);
  assert.equal(resolved.includes('^(?i)"([^"]*\\\\Uninstall theClockPoker\\.exe)"'), true);
  assert.match(resolved, /Join-Path \$installDir 'theClockPoker\.exe'/);
  assert.match(resolved, /Test-Path -LiteralPath \$installed -PathType Leaf/);
  assert.match(resolved, /install directory does not contain theClockPoker\.exe/);
  assert.equal(
    resolved.includes("$recorded.TrimEnd('\\').ToLowerInvariant() -ne $installDir.TrimEnd('\\').ToLowerInvariant()"),
    true,
  );
  assert.match(resolved, /InstallLocation cross-check: absent/);
  assert.match(resolved, /hive: \$hive/);
  assert.match(resolved, /key: \$\(\$entry\.Name\)/);
  assert.match(resolved, /install dir: \$installDir/);
  const installDirAssignments = [...resolved.matchAll(/\$installDir\s*=\s*([^\r\n]+)/g)].map((match) => (match[1] ?? '').trim());
  assert.deepEqual(installDirAssignments, ['Split-Path -Parent $uninstaller']);
  const patternAt = resolved.indexOf("$raw -notmatch '^(?i)\"");
  const matchAt = resolved.indexOf('$uninstaller = $Matches[1]');
  const splitAt = resolved.indexOf('$installDir = Split-Path -Parent $uninstaller');
  assert.ok(patternAt >= 0 && matchAt > patternAt && splitAt > matchAt);
  const crossAt = resolved.indexOf('$crossPath = "${hive}:\\Software\\$($entry.Name)"');
  const crossReadAt = resolved.indexOf("Get-ItemProperty -LiteralPath $crossPath");
  assert.ok(crossAt >= 0 && crossReadAt > crossAt);
  const locationReads = [...resolved.matchAll(/(\$\w+)\.InstallLocation/g)].map((match) => match[1]);
  assert.deepEqual(locationReads, ['$crossProps']);
  assert.doesNotMatch(resolved, /\$props\.InstallLocation|\$entry\.InstallLocation|\$item\.InstallLocation/);
  assert.doesNotMatch(yaml, /Programs\\theClockPoker/);
  assert.doesNotMatch(yaml, /%LOCALAPPDATA%/);
  assert.doesNotMatch(yaml, /Program Files/);

  const click = reviewSteps.find((step) => step.name === 'Packaged click-through');
  assert.match(click?.run ?? '', /Remove-Item Env:GITHUB_TOKEN/);
  assert.match(click?.run ?? '', /Remove-Item Env:GH_TOKEN/);
  assert.match(click?.env ?? '', /THECLOCKPOKER_E2E_RELEASE_REVIEW:\s*'1'/);
  for (const name of SCREENSHOTS) assert.equal(review.includes(name), true, name);

  const upload = reviewSteps.find((step) => step.uses.includes('actions/upload-artifact'));
  assert.match(upload?.text ?? '', /if:\s*always\(\)/);
  assert.match(upload?.text ?? '', /name:\s*windows-release-review-\$\{\{\s*inputs\.release_id\s*\}\}/);
  assert.match(upload?.text ?? '', /retention-days:\s*30/);

  const uninstall = reviewSteps.find((step) => step.name === 'Uninstall');
  assert.ok(uninstall);
  assert.match(uninstall?.text ?? '', /if:\s*always\(\)/);
  assert.match(uninstall?.run ?? '', /Remove-Item Env:GITHUB_TOKEN/);
  assert.match(uninstall?.run ?? '', /Remove-Item Env:GH_TOKEN/);
  assert.match(uninstall?.env ?? '', /INSTALL_DIR:\s*\$\{\{\s*steps\.resolve\.outputs\.install_dir\s*\}\}/);
  assert.match(uninstall?.env ?? '', /UNINSTALL_STRING:\s*\$\{\{\s*steps\.resolve\.outputs\.uninstall_string\s*\}\}/);
  assert.match(uninstall?.env ?? '', /UNINSTALL_KEY:\s*\$\{\{\s*steps\.resolve\.outputs\.uninstall_key\s*\}\}/);
  assert.match(uninstall?.run ?? '', /\$env:INSTALL_DIR/);
  assert.match(uninstall?.run ?? '', /\$env:UNINSTALL_STRING/);
  assert.match(uninstall?.run ?? '', /\$env:UNINSTALL_KEY/);
  assert.doesNotMatch(uninstall?.text ?? '', /InstallLocation/);
  assert.doesNotMatch(uninstall?.run ?? '', /Get-ItemProperty|Get-ChildItem|HKCU|HKLM/);
  assert.match(uninstall?.run ?? '', /\/S/);
  assert.match(uninstall?.run ?? '', /-Wait -PassThru/);
  assert.match(uninstall?.run ?? '', /install directory remains/);
  assert.match(uninstall?.run ?? '', /uninstall registry key remains/);
  assert.match(uninstall?.run ?? '', /AddSeconds\(60\)/);
  assert.match(uninstall?.run ?? '', /Start-Sleep -Seconds 2/);
  assert.match(uninstall?.run ?? '', /LOCALAPPDATA/);

  const uses = [...yaml.matchAll(/^\s*(?:-\s*)?uses:\s*(\S+)/gm)].map((match) => match[1] ?? '');
  assert.ok(uses.length >= 4);
  for (const use of uses) assert.match(use, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40}$/, use);
  assert.doesNotMatch(yaml, /uses:\s*\S+@v\d/);
});

test('uninstall string parent is the install directory', () => {
  assert.equal(installDirFromUninstallString('"D:\\Room\\Clock\\Uninstall theClockPoker.exe" /currentuser'), 'D:\\Room\\Clock');
  assert.equal(installDirFromUninstallString('"D:\\Room\\Clock\\uninstall theclockpoker.EXE"'), 'D:\\Room\\Clock');
  assert.equal(installDirFromUninstallString('D:\\Room\\Clock\\Uninstall theClockPoker.exe'), null);
  assert.equal(installDirFromUninstallString('"D:\\Room\\Clock\\theClockPoker.exe"'), null);
  assert.equal(installDirsEqual('D:\\Room\\Clock', 'd:\\room\\clock\\'), true);
  assert.equal(installDirsEqual('D:\\Room\\Clock', 'D:\\Other'), false);
});

function installDirFromUninstallString(raw: string): string | null {
  const match = /^"(.*\\Uninstall theClockPoker\.exe)"/i.exec(raw);
  if (!match?.[1]) return null;
  const slash = match[1].lastIndexOf('\\');
  if (slash <= 0) return null;
  return match[1].slice(0, slash);
}

function installDirsEqual(installDir: string, recorded: string): boolean {
  return installDir.replace(/\\+$/, '').toLowerCase() === recorded.replace(/\\+$/, '').toLowerCase();
}

type Step = { name: string; text: string; env: string; run: string; uses: string };

function workflowJobs(yaml: string): Record<string, string> {
  const start = yaml.indexOf('\njobs:\n');
  assert.notEqual(start, -1);
  const lines = yaml.slice(start + '\njobs:\n'.length).split('\n');
  const jobs: Record<string, string> = {};
  let name = '';
  let buf: string[] = [];
  const flush = () => {
    if (name) jobs[name] = buf.join('\n');
  };
  for (const line of lines) {
    const match = /^ {2}([a-z0-9-]+):\s*$/.exec(line);
    if (match?.[1]) {
      flush();
      name = match[1];
      buf = [line];
      continue;
    }
    buf.push(line);
  }
  flush();
  return jobs;
}

function inputBlock(inputs: string, name: string): string {
  const needle = `\n      ${name}:\n`;
  const start = inputs.indexOf(needle);
  assert.notEqual(start, -1, name);
  const rest = inputs.slice(start + needle.length);
  const next = rest.search(/\n      [a-z_]+:\n/);
  return next === -1 ? rest : rest.slice(0, next);
}

function beforeSteps(job: string): string {
  const at = job.indexOf('\n    steps:\n');
  assert.notEqual(at, -1);
  return job.slice(0, at);
}

function permissionBlock(job: string): string {
  const lines = beforeSteps(job).split('\n');
  const start = lines.findIndex((line) => line === '    permissions:');
  assert.notEqual(start, -1);
  const block: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('      ')) block.push(line);
    else break;
  }
  return block.join('\n');
}

function permissionKeys(job: string): string[] {
  return permissionBlock(job).split('\n').map((line) => /^ {6}([A-Za-z-]+):/.exec(line)?.[1] ?? '').filter(Boolean);
}

function jobSteps(job: string): Step[] {
  const at = job.indexOf('\n    steps:\n');
  assert.notEqual(at, -1);
  const lines = job.slice(at + '\n    steps:\n'.length).split('\n');
  const chunks: string[][] = [];
  for (const line of lines) {
    if (line.startsWith('      - ')) {
      chunks.push([line]);
      continue;
    }
    if (chunks.length) chunks[chunks.length - 1]?.push(line);
  }
  return chunks.map((chunk) => {
    const text = chunk.join('\n');
    const name = /(?:^|\n) {6}- name:\s*(.+)$/m.exec(text)?.[1]?.trim()
      ?? /(?:^|\n) {8}name:\s*(.+)$/m.exec(text)?.[1]?.trim()
      ?? '';
    const uses = /uses:\s*(\S+)/.exec(text)?.[1] ?? '';
    return { name, text, env: fieldBlock(chunk, 'env'), run: fieldBlock(chunk, 'run'), uses };
  });
}

function fieldBlock(lines: string[], field: 'env' | 'run'): string {
  const header = lines.findIndex((line) => new RegExp(`^ {8}${field}:\\s*(.*)$`).test(line));
  if (header < 0) return '';
  const headerLine = lines[header] ?? '';
  const inline = new RegExp(`^ {8}${field}:\\s*(.*)$`).exec(headerLine)?.[1] ?? '';
  if (inline !== '|' && inline !== '|-' && inline !== '>' && inline !== '>-') {
    if (field === 'env') {
      const body: string[] = [];
      for (const line of lines.slice(header + 1)) {
        if (line.trim() === '') continue;
        if (!line.startsWith('          ')) break;
        body.push(line);
      }
      return body.join('\n');
    }
    return inline;
  }
  const body: string[] = [];
  for (const line of lines.slice(header + 1)) {
    if (line.trim() === '') {
      body.push(line);
      continue;
    }
    if (!line.startsWith('          ')) break;
    body.push(line);
  }
  return body.join('\n');
}

function runBodies(yaml: string): string[] {
  const bodies: string[] = [];
  for (const job of Object.values(workflowJobs(yaml))) {
    for (const step of jobSteps(job)) bodies.push(step.run);
  }
  return bodies;
}
