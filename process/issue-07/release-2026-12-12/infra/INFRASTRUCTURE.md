# Issue 7 independent infrastructure preflight

Checked Dec 12 2026, 07:04 to 07:07 UTC. Read-only production checks. No deployment, writes, generation or smoke charges from this audit. The production state below predates release activities. Recovery commit 54cd6fc applies the final Muse patch targeting e3bd8d1. The original Git SHA isn't the reconstructed commit's SHA.

## Decision

Both production sites are manual Netlify deployments. Their authenticated site records have no associated Git repository or production branch. Both published deploys return null branch and commit reference. A GitHub push alone won't deploy these sites. The earlier command used Netlify CLI with an explicit site ID from each site's subdirectory, production context, build enabled, and the production flag. The local CLI is 26.1.0 running Node 22.23.5. No need to link Git or change branch settings. A manual deploy must pin the site and verify the checkout independently. Avoid previews, which have real provider and admin variables without a fake provider override.

## Before deployment

- The builder and Learn pages return 200. Production denies microphone access on pages as expected before the patch. The CSP contains the gift site and Cloudflare challenge origin. Config reports live generation, a 5,000,000 microdollar individual cap and test mode off. Cloudflare dashboard hostname settings and real challenge completion remain unverified.
- Builder app.mjs, coach.mjs and app.css match the public base byte for byte. The served home HTML is 44 bytes shorter and first differs at line 67, a guide link. Don't assume the entire production tree equals GitHub. Use the recorded published deploy IDs for rollback.
- Gift play and raw sample routes return 200 with CSP and denied microphone. Gift CSS matches the GitHub base. No private share was opened.
- Both origins and the remote worker flag are valid. Netlify has Vertex and Turnstile variables. No explicit site AWS key trio appeared, so there's no evidence that Bedrock fallback is ready. The remote Best gateway uses Vertex. Keep the existing provider configuration unless dedicated credentials and provider eligibility are verified.
- Authenticated admin spend and a read-only database transaction agree on 4,049 microdollars settled and zero reserved. Zero active jobs, zero reservations since midnight Eastern. This is historical site ledger usage, separate from the new smoke budget.
- Verified DB owner login with role creation and worker login without it. Worker lacks project update and import read, has job update. Production has the 0008 coach field and none of the markers for 0009 through 0012.
- Oracle arm64 host responded. Both services active, env file root-owned mode 0600, check-env passed, three audit rules reported. A separate variable-name inspection produced stderr, so the check-env result is the evidence for required variable presence. Worker jobs.mjs differs from the GitHub base. Ledger, validator and engine entry match. No prior rollback directory for this release observed.

## Deployment controls and failure testing

- Never run the unmodified helper against the recovered commit. It expects e3bd8d1 and an origin without a .git suffix. Replace both checks deliberately with exact verified identifiers. Use a process lock, the configured SSH identity and pinned known host, and a clean tree. Keep credentials out of command arguments and logs.
- Assert the actual JSON pause reason equals paused and check the switch and job drain before deployment. The helper's resting-only test falsely accepts incident mode. Confirm Turnstile real mode before opening generation. Don't interpret curl success alone as a state transition.
- Let the production builder deploy apply migrations. Check all four markers separately. Apply the role file in one transaction with the current worker password after migration. Local psql is absent. The installed pg client can use TLS with certificate checks. The role SQL resets grants and the password, so keep the exact current password.
- Preserve the actual worker app and image pins before replacing it. The setup script removes app.old. Check both services, worker hashes and grants before deploying gifts from the same commit and reopening. If rollback is required, pause, restore previous published deploys and worker backup, keep additive DB migrations and grants, and verify the combination before unpausing.
- Fourteen mocked script scenarios ran, including a known false positive when a different rest reason is returned. Three isolated filesystem rollback simulations verified missing backup refusal, failed swap recovery and successful swap. Simulated systemd calls don't prove service health.
- Offline PGlite applied the first eight SQL files, verified that premature role SQL fails and transaction rollback preserves grants, rolled back and retried each new migration, applied the full role twice with a dummy password, verified nine grant checks and confirmed duplicate 0009 fails. This doesn't establish production deploy ordering or actual database locking.

## Receipts

The private operations folder holds baseline.txt, fresh.txt, dbcheck.txt, simulation.txt, rollback.txt, migration.txt and their scripts. Keep local credentials, private paths and operational identifiers out of public artifacts. The simulations use local shims and disposable data.
