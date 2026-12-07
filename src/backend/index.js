// First, so that every schema the server defines compiles on first use.
import "zod/compile";
import { createServerApp } from "./server-app.js";

const app = createServerApp(process.env);
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    app.shutdown(signal);
    process.exit(0);
  });
}
app.server.listen(Number(process.env.PORT), process.env.HOST);
