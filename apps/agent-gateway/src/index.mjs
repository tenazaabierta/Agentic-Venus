import { startServer } from './server.mjs';

startServer()
  .then(({ runtime }) => {
    console.log(
      `${runtime.config.serviceName} listening on http://${runtime.config.host}:${runtime.config.port}`,
    );
  })
  .catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
