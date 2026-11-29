export function firstRunSmokeProblems(input: { output: string; commands: readonly string[] }): string[] {
  const problems: string[] = [];
  if (!input.output.includes('controller window open')) problems.push('controller window did not open');
  if (!input.output.includes('tv window open')) problems.push('tv window did not open');
  for (const line of input.output.split(/\r?\n/)) {
    if (!line.startsWith('message box:')) continue;
    if (/tunnel/i.test(line)) problems.push('tunnel error dialog');
  }
  for (const command of input.commands) {
    if (/(^|[\\/])cloudflared(\.exe)?$/i.test(command) || /\bcloudflared(\.exe)?\b/i.test(command)) {
      problems.push('cloudflared child was spawned');
      break;
    }
  }
  return problems;
}
