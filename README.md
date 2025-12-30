## Run Locally (Steps)

1) **Unzip / clone and go to project**
```bash
cd ksense-assessment

Check Node version (needs 18+)
node -v
Set API key

macOS / Linux:
export API_KEY=ak_6f2883e2e2acf0fdfe3ce10f7c754fcdf0ce173152c81759


Windows (PowerShell):
$env:API_KEY="ak_6f2883e2e2acf0fdfe3ce10f7c754fcdf0ce173152c81759"
Build (TypeScript → dist)


npm run build
Run (prints alert lists)


node dist/index.js
Optional: Submit results

macOS / Linux:
export SUBMIT_RESULTS=true
node dist/index.js

Windows (PowerShell):
$env:SUBMIT_RESULTS="true"
node dist/index.js