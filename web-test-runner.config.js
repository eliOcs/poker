import fs from "node:fs";
import path from "node:path";

const FRONTEND_ROOT = path.resolve("src/frontend");
const TOP_LEVEL_ASSET = /^\/[^/]+\.[a-z0-9]+$/i;
const NESTED_ASSET =
  /^\/(?:assets|fonts|styles)\/(?:[a-z0-9_-]+\/)*[a-z0-9_.-]+$/i;

export default {
  files: "test/frontend/**/*.test.js",
  // Bound browser load so timing-sensitive app tests remain reliable.
  concurrency: 2,
  testRunnerHtml: (testFrameworkImport) => `
    <!doctype html>
    <html>
      <head>
        <link rel="stylesheet" href="/app.css" />
      </head>
      <body>
        <script type="module" src="${testFrameworkImport}"></script>
      </body>
    </html>
  `,
  nodeResolve: {
    exportConditions: ["production", "default"],
  },
  middleware: [
    async (ctx, next) => {
      if (TOP_LEVEL_ASSET.test(ctx.path)) {
        const fileName = ctx.path.slice(1);
        if (fs.existsSync(path.join(FRONTEND_ROOT, fileName))) {
          ctx.url = `/src/frontend/${fileName}`;
        }
      } else if (NESTED_ASSET.test(ctx.path)) {
        const fileName = ctx.path.slice(1);
        if (fs.existsSync(path.join(FRONTEND_ROOT, fileName))) {
          ctx.url = `/src/frontend/${fileName}`;
        }
      }
      await next();
    },
  ],
  port: 8765,
  testFramework: {
    config: {
      timeout: 5000,
    },
  },
  browserStartTimeout: 60000,
  testsStartTimeout: 30000,
  testsFinishTimeout: 30000,
  coverageConfig: {
    include: ["src/frontend/**/*.js"],
    threshold: { statements: 100, branches: 100, functions: 100, lines: 100 },
    report: true,
    reportDir: "coverage/frontend",
    reporters: ["text-summary", "html", "json-summary"],
  },
};
