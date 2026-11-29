import { cpSync, rmSync } from 'node:fs';

rmSync('dist/public', { recursive: true, force: true });
rmSync('dist/migrations', { recursive: true, force: true });
cpSync('public', 'dist/public', { recursive: true });
cpSync('migrations', 'dist/migrations', { recursive: true });
