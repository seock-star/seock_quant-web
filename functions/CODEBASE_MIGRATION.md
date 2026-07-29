# Firebase Functions codebase migration

## Current safety state

- Production has one scheduled function: `scheduledMaintenanceDispatcher`.
- The dispatcher runs at most one allowlisted task per invocation.
- Missing cost-control configuration is fail-closed (`paused`).
- The eleven former scheduled exports are retired and guarded by
  `deploymentArchitecture.test.js`.

## Target packages

The intended Firebase codebases are recorded in
`functionCodebaseManifest.js`:

- `collection`: scheduled collection, backfills, snapshots, universes
- `market`: market-risk indicators and history
- `screener`: search, screening, technical preview, buy checkpoint
- `backtest`: single-stock and portfolio engines
- `account`: profile and preset persistence

## Safe migration order

1. Extract provider clients (KIS, DART, Finnhub, Yahoo, FRED) into modules
   that have no Firebase trigger exports.
2. Extract collection task implementations and inject Firestore, provider
   clients, cost controls, locks, and clocks.
3. Add contract tests for every extracted task, including fail-closed cost
   controls and non-destructive merge behavior.
4. Create a standalone `functions-collection` package and deploy its functions
   under temporary `V2` names.
5. Keep all schedules paused, run one administrator-approved dry run, compare
   Firestore writes and logs, then migrate the production function names.
6. Only after collection is stable, repeat the process for market, screener,
   backtest, and account codebases.

Do not copy the monolithic `index.js` into multiple source directories. That
would duplicate initialization, secrets, dependencies, and deployment risk
without providing real isolation.
