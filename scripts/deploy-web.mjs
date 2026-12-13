import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

// Build the browser client and replace the static directory on the OrangePi.
// The API stays on the same origin, so no DNS or certificate change is needed.
const root = fileURLToPath(new URL('../', import.meta.url));
const host = process.env.QBANK_WEB_SSH_HOST || 'orangepi';
const remote = process.env.QBANK_WEB_REMOTE || '/home/orangepi/qbank/web';

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {cwd: root, stdio: 'inherit', ...options});
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} 失败`);
}

run(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['build:web']);
run('ssh', [host, `mkdir -p ${remote}`]);
run('rsync', ['-a', '--delete', `${root}web/dist/`, `${host}:${remote}/`]);
run('ssh', [host, `test -s ${remote}/index.html && test -d ${remote}/assets`]);
console.log(`网页端已发布：https://qbank.acharrystar.top:8013/`);
