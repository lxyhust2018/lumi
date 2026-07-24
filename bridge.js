const http = require('http');
const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH;
http.createServer((req, res) => {
  const targetPath = BASE_PATH + (req.url === '/' ? '' : req.url);
  const proxyReq = http.request({
    hostname: '127.0.0.1', port: 3001, path: targetPath, method: req.method, headers: req.headers
  }, proxyRes => {
    res.writeHead(proxyRes.statusCode, proxyRes.headers);
    proxyRes.pipe(res, { end: true });
  });
  req.pipe(proxyReq, { end: true });
}).listen(3000, () => console.log('Bridge is listening on 3000 and forwarding to 3001'));
