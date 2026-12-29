import { scan } from './scan.mjs';

process.once('message', async ({ bytes, expected }) => {
  try {
    const result = await scan(bytes, expected);
    process.send(result, error => process.exit(error ? 1 : 0));
  } catch {
    process.exitCode = 1;
    process.disconnect();
  }
});
