const fs = require("node:fs")
const path = require("node:path")
const ts = require("typescript")

require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8")
  const compiled = ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  })
  module._compile(compiled.outputText, filename)
}

require(path.resolve(__dirname, "../lib/core.test.ts"))
require(path.resolve(__dirname, "../lib/history-display.test.ts"))
require(path.resolve(__dirname, "../lib/local-models.test.ts"))
require(path.resolve(__dirname, "../lib/compare-run.test.ts"))
require(path.resolve(__dirname, "../lib/workflow-features.test.ts"))
