import { readdir, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';

const files = (await Promise.all(['server', 'scripts', 'client'].map(async (dir) =>
  (await readdir(dir, { recursive: true })).filter((name) => /\.(js|jsx|css|html|sql)$/.test(name)).map((name) => dir + '/' + name)
))).flat().concat('vite.config.js');

for (const file of files) {
  const source = await readFile(file, 'utf8');
  if (/[ \t]+\r?$/m.test(source) || !source.endsWith('\n')) {
    console.error(file + ' contains trailing whitespace or lacks a final newline.');
    process.exitCode = 1;
  }
  if (file.endsWith('.js')) {
    const { status } = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
    if (status !== 0) process.exitCode = 1;
  }
}
if (!process.exitCode) console.log('Source checks passed.');
