# Upload repair · December 12, 2026

**Production reopened at 11:56 a.m. Eastern on [421f1b1](https://github.com/stevenammer/if-i-could-would-you/commit/421f1b105b456c40740b0c14bfa8b4813dbcb026).** This supersedes the earlier upload and function digest caveats. It doesn't certify a subsequent interface change or the owner's phone test.

## Cause

At 10:54:44 Eastern, the production API logged worker_not_found with worker_error for 23,025 TXT bytes. No filename or content was logged. The correct worker path was among the 15 candidates. The earlier local build ZIP successfully extracted text. I treated that as incomplete evidence because its digest differed from Netlify. The distinction mattered.

The build resolved file patterns from the builder directory. CLI 26.1.0 found no functions cache and repackaged from the repository root. I replayed that packaging step using the CLI's normalization and zip-it-and-ship-it 14.7.1 with Node 22.23.5. The resulting eight hashes matched the eight previous production digests. All eight lacked the worker. The old API package reproduced the logged error with a local multipart request.

## Change and proof of deployment

Only the builder netlify.toml changed. It pins the build to 22.23.5 and includes the extraction files and parser dependencies under both directory bases. The deployed runtime reports nodejs22.x. The pin applies to the build. Application JS, UI, database, Oracle and gifts are unchanged from [1c6cbbf](https://github.com/stevenammer/if-i-could-would-you/commit/1c6cbbf7a9e7529e71b76c034d091e747c39bf18).

Both sites were still manual production deployments. I pushed the configuration to fix/issue7-netlify-worker, paused generation, confirmed zero jobs and reservations, and deployed the builder. I compared all eight builder SHA-256 digests to the independently built archives, checked the schedule and static responses, verified the worker, migrations, role and spending controls, and reopened generation. Both unchanged gift functions were separately reconstructed and matched their production SHA-256 digests. Their jobs don't require the document extractor.

The patched API archive has SHA-256 98ebc5a197e5fe8fc7d50336c31d8352b4c1b8a3c59cc5a72ccea04bced97d64. I checked the three extraction files against Git and the four parser dependencies in every rebuilt ZIP. This comparison uses provider-reported digests. It doesn't require downloading live executable code.

## Tests and limits

- 139 targeted tests passed with no skips. The old package returned HTTP 400 for the import. The repaired package returned 201 for text/plain, omitted type and application/octet-stream. Each had one attachment at See, a completed simulated assessment and an import excerpt in context. The extractor retained the full normalized text. Markdown and PDF also extracted.
- The local probes unpacked fresh copies and appended an export for the existing extractor or route factory. They used an isolated test database and fake provider. The recorded digests are from the untouched ZIPs. A real phone, live challenge, AI interpretation and end-to-end gift generation remain separate checks.
- The live public smoke passed twelve page visits at 390 and 1280 pixels, including the two interactive samples. Chromium still logged the unsupported webrtc CSP directive. No added provider calls, spending changes, schema changes or role grants were needed.
- Full regression on 421f1b1 with Docker and the previously described generated PDF fixture passed all 933 tests in one invocation, with no skips, failures or cancellations. This includes the ledger traces and the previously intermittent upstream fixture.

## Future releases

Keep both sets of included_files patterns. From the repo root and from the builder directory, verify the actual CLI packaging path before promoting a deploy. Check the worker, extraction core, parser dependencies and normalized text with the full-size fixture. Compare the function hashes with the published deployment. Never use the presence of files in the first build directory as proof of what shipped. Preserve the live UI changes separately from this config patch.
