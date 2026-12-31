import { createAppOwnerPasswordHash } from '../lib/app-owner-auth.js';

function readHidden(prompt) {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
    return Promise.reject(new Error('Run this command in a private interactive terminal.'));
  }

  return new Promise((resolve, reject) => {
    let value = '';
    process.stdout.write(prompt);
    process.stdin.setRawMode(true);
    process.stdin.resume();

    const finish = (error) => {
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdin.removeListener('data', onData);
      process.stdout.write('\n');
      if (error) reject(error);
      else resolve(value);
    };

    const onData = (chunk) => {
      for (const character of chunk.toString('utf8')) {
        if (character === '\u0003') return finish(new Error('Cancelled.'));
        if (character === '\r' || character === '\n') return finish();
        if (character === '\u007f' || character === '\b') {
          value = value.slice(0, -1);
          process.stdout.write('\b \b');
        } else if (character >= ' ') {
          value += character;
          process.stdout.write('*');
        }
      }
    };

    process.stdin.on('data', onData);
  });
}

try {
  const password = await readHidden('Choose a DM Pilot owner password (12+ characters): ');
  const confirmation = await readHidden('Confirm owner password: ');
  if (password !== confirmation) throw new Error('Passwords do not match.');
  const hash = await createAppOwnerPasswordHash(password);
  process.stdout.write('\nSet this value as APP_OWNER_PASSWORD_HASH in your hosting environment:\n\n');
  process.stdout.write(hash + '\n\n');
  process.stdout.write('Keep the hash private. Never commit it or share it in chat.\n');
} catch (error) {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
}
