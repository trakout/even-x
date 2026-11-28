// Local-only driver for the real native simulator. No API responses or bridge
// methods are mocked. Use only with the disposable even-x-camofox-test stack.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer } from 'vite';

const origin = process.env.QA_SERVER;
if (!origin?.startsWith('https://')) throw new Error('QA_SERVER must be the HTTPS origin of the disposable local stack');
let command = null;
let state = {};
const client = `
const actions = {
  pair() { document.querySelector('#address').value=${JSON.stringify(origin)}; document.querySelector('#key').value='0'.repeat(64); document.querySelector('#pair').requestSubmit(); },
  refresh() { document.querySelector('#refresh').click(); },
  signin() { document.querySelector('#signin').click(); },
  done() { document.querySelector('#done').click(); },
  next() { document.querySelector('#next').click(); },
  prev() { document.querySelector('#prev').click(); },
  cancel() { document.querySelector('#cancel-request').click(); },
  forget() { document.querySelector('#forget').click(); }
};
setInterval(async () => {
  const action = await fetch('/__qa/command').then(r=>r.json());
  if(action) actions[action]();
  const text = id => document.getElementById(id)?.textContent;
  await fetch('/__qa/state', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
    status:text('status'), author:text('author'), body:text('body'), position:text('position'),
    busy:document.querySelector('#refresh').disabled,
    cancelVisible:!document.querySelector('#cancel-request').hidden,
    desktopVisible:!document.querySelector('#desktop').hidden,
    desktop:document.querySelector('#screen').src,
    pairDisabled:document.querySelector('#submit-pair').disabled
  })});
}, 250);
`;
const server = await createServer({
  server: { host: '127.0.0.1', port: 5174, strictPort: true },
  plugins: [{
    name: 'native-simulator-qa',
    transformIndexHtml() { return [{tag:'script',attrs:{type:'module'},children:client,injectTo:'body'}]; },
    configureServer(vite) {
      vite.middlewares.use('/__qa', (req,res,next) => {
        res.setHeader('Content-Type','application/json');
        if(req.url==='/command' && req.method==='GET') { res.end(JSON.stringify(command)); command=null; }
        else if(req.url==='/state' && req.method==='GET') res.end(JSON.stringify(state));
        else if(req.method==='POST') {
          let body=''; req.on('data',chunk=>body+=chunk);
          req.on('end',()=>{ try {
            if(req.url==='/command') { const action=JSON.parse(body).action; if(!['pair','refresh','signin','done','next','prev','cancel','forget'].includes(action)) throw Error(); command=action; }
            else if(req.url==='/state') state=JSON.parse(body);
            else { res.statusCode=404; }
            res.end('{}');
          } catch {res.statusCode=400;res.end('{}');} });
        } else next();
      });
    }
  }]
});
await server.listen();
const requireSimulator = createRequire(import.meta.resolve('@evenrealities/evenhub-simulator/package.json'));
const binary = process.platform === 'win32' ? 'evenhub-simulator.exe' : 'evenhub-simulator';
const path = requireSimulator.resolve(`@evenrealities/sim-${process.platform}-${process.arch}/bin/${binary}`);
const simulator = spawn(path, ['--automation-port','9898',server.resolvedUrls.local[0]], {stdio:'inherit'});
const stop=()=>simulator.kill();
process.once('SIGINT',stop);process.once('SIGTERM',stop);
try {await once(simulator,'exit');} finally {await server.close();}
