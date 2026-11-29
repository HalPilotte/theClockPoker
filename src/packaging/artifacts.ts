export const REVIEW_BYTES = 250 * 1024 * 1024;

export function sizeSummary(files: ReadonlyArray<{ name: string; bytes: number }>): string {
  const lines = ['### Artifact sizes', '', '| Artifact | Bytes |', '| --- | ---: |'];
  const notes: string[] = [];
  for (const file of files) {
    lines.push(`| ${file.name} | ${file.bytes} |`);
    if (file.bytes > REVIEW_BYTES) {
      notes.push(`${file.name} is over 250 MiB (${file.bytes} bytes). Bring this size back to review. The job does not fail for size.`);
    }
  }
  if (notes.length > 0) {
    lines.push('');
    for (const note of notes) lines.push(note);
  }
  return `${lines.join('\n')}\n`;
}
