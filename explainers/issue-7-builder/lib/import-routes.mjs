// CONTRACT v5: bring your own context. Imports (paste, any file, chat-export pick), privacy flags with confirm, the one
// import assessment charged to See, and the free export at any point. Registered by createBuilderApp with the stage
// routes' helpers, so every route has the v4 rules: no session 401, under 18 403, someone else's project 404, and
// every answer is Cache-Control: private, no-store. The only model calls here are jobs that go through callOnce.
import { IMPORT_LIMITS, STAGE_LIMITS, reserveMicros, limitFor } from './caps.mjs';
import { extractFile } from './extract.mjs';
import { runJob, VISION_IMAGES } from './jobs.mjs';
import { MESSAGES } from './messages.mjs';
import { specMarkdown } from './stages.mjs';
import { coachMarkdown, coachState } from './coach.mjs';
import { redactSecrets } from './privacy.mjs';
import { appendEntry, ensureBackfill, deriveStage, THREAD_STAGES, resolveActiveStage, stageLockedExtra, allEntries, threadMarkdown } from './thread.mjs';
import { specStateView, specRevisions } from './spec.mjs';
import { debriefView } from './debrief.mjs';
import { zipFiles } from './zip.mjs';
import { DENIED_PERMISSIONS_POLICY } from './headers.mjs';
import {
  ent, entDeep, IMPORT_KINDS, IMPORTED_LABEL, privacyFlags, trimUtf8, byteLength, guessKind, cleanSource, importView,
  contextMarkdown, turnsMarkdown, continuePrompt, assessStateView,
} from './imports.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_STORE = { 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex', 'permissions-policy': DENIED_PERMISSIONS_POLICY };
const ASSESS_MAX = () => reserveMicros({ call: 'import_assess', tier: 'fast', inputBytes: limitFor('import_assess', 'fast').maxInputBytes });
const VISION_MAX = () => reserveMicros({ call: 'import_vision', tier: 'fast', inputBytes: limitFor('import_vision', 'fast').maxInputBytes });
const TEXT_FILE = /\.(md|json|txt|html|htm|css|js|mjs|svg|csv)$/i;

export function registerImportRoutes(d) {
  const { on, json, fail, adult, ownProject, readJson, privacyCheck, createJob, refuseIfResting, rate, ctx, stages } = d;
  const { sql } = ctx;
  const nowIso = () => ctx.clock.now().toISOString();
  // A file name or a chat title can carry a secret the text screen never sees, and both are echoed
  // into the thread, the import list, the export and (for images) a prompt. Mask any flagged value
  // in a label before it is stored or shown, the same masking the export applies to import text.
  // A source label, file name or chat title can itself be the secret. It is hidden whole,
  // with no first-four-characters excerpt, everywhere it is stored or echoed.
  const maskLabel = (value) => (typeof value === 'string' && value ? redactSecrets(value) : value);
  const route = (tail) => new RegExp(`^/api/projects/([^/]+)/${tail}$`);

  async function importRow(project, importId) {
    if (!UUID.test(importId)) fail(404, 'not_found', "That import isn't on this project.");
    const rows = await sql('SELECT * FROM imports WHERE id = $1 AND project_id = $2', [importId, project.id]);
    if (!rows.length) fail(404, 'not_found', "That import isn't on this project.");
    return rows[0];
  }

  // Stores one import under the project's limits, in one transaction with the project row locked so two uploads can't
  // both squeeze past them: at most 10, and at most 102_400 bytes in all. What doesn't fit is cut, and the import
  // says so (trimmed, keptBytes). The privacy flags are worked out on the kept text, which is what a model could see.
  // The composer attaches at any stage (See/Spec/Spend/Build); the client names the stage it
  // is looking at so the attachment entry lands in that stage of the thread. Absent or invalid
  // falls back to the derived stage, exactly as before.
  // Stage locking: an import lands only in the active stage. A named stage that is
  // completed or future is refused; an absent stage is the active one, and the
  // attachment entry is tagged with the active stage.
  async function importStage(project, named) {
    const activeStage = await resolveActiveStage(sql, project);
    if (named !== undefined && named !== null && named !== '' && named !== activeStage) {
      fail(409, 'stage_locked', 'That stage is locked. Bring things in during the current stage; earlier stages stay as they are.', stageLockedExtra(activeStage));
    }
    return activeStage;
  }
  async function requireImportMutable(project) {
    const activeStage = await resolveActiveStage(sql, project);
    if (!['see', 'spec'].includes(activeStage)) {
      fail(409, 'stage_locked', 'Imports are locked once you move to Spend. Earlier stages stay as they are.', stageLockedExtra(activeStage));
    }
    return activeStage;
  }
  async function addImports(project, items, stage = null) {
    return d.stageWrite(project, [stage], async (tx, fresh) => {
      // Thread: history lands before the new attachment entry (dedupe by import id).
      await ensureBackfill(tx, fresh);
      const have = await tx('SELECT COUNT(*)::int AS n, COALESCE(SUM(kept_bytes), 0)::int AS bytes, COALESCE(MAX(n), 0)::int AS last FROM imports WHERE project_id = $1', [project.id]);
      let { n: count, bytes: used, last } = have[0];
      if (count + items.length > IMPORT_LIMITS.maxImports) fail(409, 'import_cap', MESSAGES.importCap, { maxImports: IMPORT_LIMITS.maxImports });
      const out = [];
      for (const item of items) {
        const full = byteLength(item.text);
        const kept = trimUtf8(item.text, Math.max(0, IMPORT_LIMITS.maxTotalBytes - used));
        const keptBytes = byteLength(kept);
        const id = ctx.uuid();
        last += 1;
        const rows = await tx(`INSERT INTO imports (id, project_id, n, source, kind, text, bytes, kept_bytes, trimmed, file_name, privacy, created_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::timestamptz) RETURNING *`,
        [id, project.id, last, maskLabel(item.source), item.kind, kept, full, keptBytes, keptBytes < full, maskLabel(item.fileName) || null, JSON.stringify(privacyFlags(kept)), nowIso()]);
        used += keptBytes;
        const view = importView(rows[0]);
        await appendEntry(tx, {
          projectId: project.id, stage: stage || deriveStage(fresh), kind: 'attachment', author: 'you', at: nowIso(),
          body: `Brought in ${view.fileName || view.source} (${view.kind}).`,
          dedupeKey: `import:${view.id}`,
          meta: { importId: view.id, source: view.source, importKind: view.kind, fileName: view.fileName,
            bytes: view.bytes, keptBytes: view.keptBytes, trimmed: view.trimmed },
        });
        out.push(view);
      }
      await tx('UPDATE projects SET updated_at = $2::timestamptz WHERE id = $1', [project.id, nowIso()]);
      return out;
    });
  }

  // Auto-assess on import (Dec 11 repair, closing the A2 ownership gap): a successful import POST
  // starts the same check the first See/coach view starts, through the stage routes' autoAssess —
  // same count cap, See budget, privacy gate and persisted blocked state, no second copy of the
  // logic. The import is already stored when this runs, so a trigger failure must not turn the
  // 201 into an error the reader retries into a duplicate: the returned state then says plainly
  // not-yet-read, and the next See view tries again.
  async function assessAfterImport(project, visitor, request) {
    try { return await stages.autoAssess(project, visitor, request); } catch {
      const imports = await stages.importsOf(project.id);
      return assessStateView({ imports, assessment: project.assessment || null, stored: project.assessment_state || null });
    }
  }

  function readKind(value, fallback) {
    if (value === undefined || value === null || value === '') return fallback;
    if (!IMPORT_KINDS.includes(value)) fail(400, 'bad_request', 'Pick what it is: a chat, research, a spec or notes.');
    return value;
  }
  function readSource(value, { required }) {
    if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) {
      if (required) fail(400, 'bad_request', 'Say where it came from, like ChatGPT, Claude or my notes.');
      return null;
    }
    if (typeof value !== 'string' || value.trim().length > IMPORT_LIMITS.sourceMax) fail(400, 'bad_request', `Name where it came from in ${IMPORT_LIMITS.sourceMax} characters or fewer.`);
    privacyCheck({ source: value });
    return cleanSource(value);
  }

  // ------------------------------------------------------------------ paste

  on('POST', route('imports'), async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    rate(request, 'imports', 30);
    const body = await readJson(request, 1024 * 1024);
    const source = readSource(body.source, { required: true });
    const kind = readKind(body.kind, undefined);
    if (!kind) fail(400, 'bad_request', 'Pick what it is: a chat, research, a spec or notes.');
    if (typeof body.text !== 'string' || !body.text.trim()) fail(400, 'bad_request', 'Paste some text first.');
    if (byteLength(body.text) > IMPORT_LIMITS.maxTotalBytes) fail(400, 'too_large', "That's more than 100 KB. Paste a shorter part, or upload it as a file and we'll keep what fits.");
    const [view] = await addImports(project, [{ source, kind, text: body.text }], await importStage(project, body.stage));
    return json(201, { ...view, assessmentState: await assessAfterImport(project, visitor, request) });
  });

  // ------------------------------------------------------------------ any file

  on('POST', route('imports/file'), async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    rate(request, 'imports', 30);
    const max = IMPORT_LIMITS.maxFileBytes;
    const tooBig = () => fail(413, 'too_large', "That file is over 6 MB. Save a smaller copy, or paste the part that matters.");
    if (request.__tooLarge || Number(request.headers.get('content-length') || 0) > max + 64 * 1024) tooBig();
    const type = request.headers.get('content-type') || '';
    if (!/^multipart\/form-data/i.test(type)) fail(400, 'bad_request', 'Send the file as a form upload in the field named file.');
    const raw = await request.arrayBuffer();
    if (raw.byteLength > max + 64 * 1024) tooBig();
    let form;
    try { form = await new Response(raw, { headers: { 'content-type': type } }).formData(); } catch { fail(400, 'bad_request', 'Send the file as a form upload in the field named file.'); }
    const stage = await importStage(project, form.get('stage'));
    const file = form.get('file');
    if (!file || typeof file === 'string') fail(400, 'bad_request', 'Send the file as a form upload in the field named file.');
    if (file.size > max) tooBig();
    if (file.size === 0) fail(400, 'empty_file', "That file is empty. Paste the text or pick another file.");
    const name = maskLabel(String(file.name || 'file').replace(/[\u0000-\u001f\u007f/\\]/g, '_')).slice(0, 200);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const result = await extractFile({ name, mime: String(file.type || ''), bytes });
    if (!result.ok) fail(400, result.code === 'zip_bomb' ? 'zip_bomb' : result.code === 'unsupported' ? 'unsupported_file' : 'unreadable_file', result.message);

    if (result.type === 'chat') {
      // Nothing is stored as an import yet: the reader picks which conversations to bring in.
      const conversations = result.conversations.slice(0, IMPORT_LIMITS.maxConversations)
        .map((c) => ({ ...c, title: maskLabel(c.title) }));
      await sql.transaction(async (tx) => {
        await tx('DELETE FROM import_pending WHERE project_id = $1', [project.id]);
        for (const [i, c] of conversations.entries()) {
          const text = trimUtf8(c.text, IMPORT_LIMITS.maxTotalBytes);
          await tx(`INSERT INTO import_pending (project_id, ref, n, title, provider, messages, text, bytes, file_name, created_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz)`, [project.id, c.ref, i + 1, c.title, c.provider, c.messages, text, c.bytes, name, nowIso()]);
        }
      });
      return json(200, { conversations: conversations.map((c) => ({ ref: c.ref, title: c.title, messages: c.messages, bytes: c.bytes, provider: c.provider })) });
    }

    const source = readSource(form.get('source'), { required: false }) || cleanSource(name, 'my file');
    if (result.type === 'image') {
      const view = await readImage(request, project, visitor, { name, mime: result.mime, bytes, source, kind: readKind(form.get('kind'), 'notes'), stage });
      return json(201, { ...view, assessmentState: await assessAfterImport(project, visitor, request) });
    }
    const [view] = await addImports(project, [{ source, kind: readKind(form.get('kind'), guessKind(name, result.text)), text: result.text, fileName: name }], stage);
    return json(201, { ...view, assessmentState: await assessAfterImport(project, visitor, request) });
  });

  // An image is read by one vision call, charged to See like the assessment. It runs now, inside this request, so the
  // image is never stored; only the text it returns is kept, as an import with the file's name.
  async function readImage(request, project, visitor, { name, mime, bytes, source, kind, stage = null }) {
    const count = (await sql('SELECT COUNT(*)::int AS n FROM imports WHERE project_id = $1', [project.id]))[0].n;
    if (count >= IMPORT_LIMITS.maxImports) fail(409, 'import_cap', MESSAGES.importCap, { maxImports: IMPORT_LIMITS.maxImports });
    await stages.refuseBusy(project.id, 'import_vision');
    await stages.refuseOverStage(project.id, 'see', VISION_MAX());
    await refuseIfResting();
    const job = await createJob(project, visitor, request, { kind: 'import_vision', key: `${project.id}:vision:${ctx.uuid()}`, stage: 'see', input: { fileName: name } });
    VISION_IMAGES.set(String(job.id), { mime, bytes });
    try { await runJob(ctx, job.id); } finally { VISION_IMAGES.delete(String(job.id)); }
    const done = (await sql('SELECT status, error_code, message, result_json FROM jobs WHERE id = $1', [job.id]))[0];
    if (done.status !== 'done') {
      if (done.error_code === 'stage_cap') fail(402, 'stage_cap', done.message || MESSAGES.stageCapSee, { stage: 'see' });
      fail(400, 'unreadable_file', done.message || MESSAGES.imageUnread);
    }
    const [view] = await addImports(project, [{ source, kind, text: String(done.result_json?.text || ''), fileName: name }], stage);
    // The job row keeps only which import it made, not the text.
    await sql('UPDATE jobs SET result_json = $2::jsonb WHERE id = $1', [job.id, JSON.stringify({ importId: view.id })]);
    return { ...view, jobId: job.id };
  }

  // ------------------------------------------------------------------ chat-export pick

  on('POST', route('imports/pick'), async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    rate(request, 'imports', 30);
    const body = await readJson(request, 16 * 1024);
    const refs = Array.isArray(body.refs) ? body.refs : null;
    if (!refs || !refs.length || refs.length > IMPORT_LIMITS.maxImports || !refs.every((r) => typeof r === 'string' && r.length <= 64) || new Set(refs).size !== refs.length) {
      fail(400, 'bad_request', 'Pick 1 to 10 conversations.');
    }
    const rows = await sql('SELECT * FROM import_pending WHERE project_id = $1 AND ref = ANY($2::text[]) ORDER BY n', [project.id, refs]);
    if (rows.length !== refs.length) fail(404, 'not_found', "That conversation isn't in the last export you brought. Upload it again.");
    const items = rows.map((r) => ({ source: cleanSource(maskLabel(`${r.provider}: ${r.title}`)), kind: 'chat', text: r.text, fileName: r.file_name }));
    const imports = await addImports(project, items, await importStage(project, body.stage));
    return json(201, { imports, assessmentState: await assessAfterImport(project, visitor, request) });
  });

  // ------------------------------------------------------------------ list, change, confirm, delete

  on('GET', route('imports'), async (request, [id]) => {
    const project = await ownProject(await adult(request), id);
    const imports = await stages.importsOf(project.id);
    const assessed = new Set(project.assessment?.importIds || []);
    const list = imports.map((i) => ({ ...i, assessed: assessed.has(String(i.id)) }));
    // Same assessmentState the coach view returns (assessStateView), derived read-only here: the
    // import POST, the confirm POST and the See view are what start a check; this list only
    // reports where it stands.
    const assessing = (await sql(`SELECT COUNT(*)::int AS n FROM jobs WHERE project_id = $1 AND kind = 'import_assess' AND status IN ('queued', 'running')`, [project.id]))[0].n > 0;
    return json(200, {
      imports: list, label: IMPORTED_LABEL,
      assessmentState: assessStateView({ imports, assessment: project.assessment || null, stored: project.assessment_state || null, assessing }),
      totalBytes: imports.reduce((n, i) => n + i.keptBytes, 0), maxBytes: IMPORT_LIMITS.maxTotalBytes, maxImports: IMPORT_LIMITS.maxImports,
      assessedAt: project.assessment?.at || null,
      // A sendable import the last assessment didn't see: the screen offers "Check what changed".
      changed: Boolean(project.assessment) && list.some((i) => i.sendable && !i.assessed),
    });
  });

  on('PATCH', route('imports/([^/]+)'), async (request, [id, importId]) => {
    const project = await ownProject(await adult(request), id);
    const editStage = await requireImportMutable(project);
    const row = await importRow(project, importId);
    const body = await readJson(request, 4096);
    if (body.source === undefined && body.kind === undefined) fail(400, 'bad_request', 'Change the label or the kind.');
    const source = body.source === undefined ? row.source : readSource(body.source, { required: true });
    const kind = body.kind === undefined ? row.kind : readKind(body.kind, row.kind);
    const rows = await d.stageWrite(project, [editStage], (tx) => tx('UPDATE imports SET source = $3, kind = $4 WHERE id = $1 AND project_id = $2 RETURNING *', [row.id, project.id, source, kind]));
    return json(200, importView(rows[0]));
  });

  on('POST', route('imports/([^/]+)/confirm'), async (request, [id, importId]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    const row = await importRow(project, importId);
    const rows = await sql('UPDATE imports SET confirmed = true WHERE id = $1 AND project_id = $2 RETURNING *', [row.id, project.id]);
    // Confirming is what makes a privacy-flagged import sendable, so the confirm itself
    // starts the same capped, budgeted, privacy-gated assessment an import POST starts:
    // the reader does not have to visit See to get what they just approved read. Before
    // this confirm the import was never sendable and never assessed.
    return json(200, { ...importView(rows[0]), assessmentState: await assessAfterImport(project, visitor, request) });
  });

  on('DELETE', route('imports/([^/]+)'), async (request, [id, importId]) => {
    const project = await ownProject(await adult(request), id);
    const editStage = await requireImportMutable(project);
    const row = await importRow(project, importId);
    await d.stageWrite(project, [editStage], (tx) => tx('DELETE FROM imports WHERE id = $1 AND project_id = $2', [row.id, project.id]));
    return json(200, { ok: true, id: row.id });
  });

  // ------------------------------------------------------------------ the assessment (section 3)

  on('POST', route('imports/assess'), async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    rate(request, 'assess', 6);
    await readJson(request, 1024);
    const sendable = (await sql(`SELECT COUNT(*)::int AS n FROM imports WHERE project_id = $1 AND (privacy = '[]'::jsonb OR confirmed = true)`, [project.id]))[0].n;
    if (!sendable) fail(409, 'nothing_to_assess', MESSAGES.nothingToAssess);
    const running = await stages.refuseBusy(project.id, 'import_assess');
    if (running) return json(202, { jobId: running.id, existing: true });
    const used = await stages.countJobs(project.id, "kind = 'import_assess'");
    if (used >= STAGE_LIMITS.assessments) fail(409, 'assess_cap', "That's five checks of what you brought. Keep going with what you have.");
    await stages.refuseOverStage(project.id, 'see', ASSESS_MAX());
    await refuseIfResting();
    const job = await createJob(project, visitor, request, { kind: 'import_assess', key: `${project.id}:assess:${used + 1}`, stage: 'see', input: {} });
    if (!job.existing) ctx.enqueue(job.id);
    return json(202, { jobId: job.id });
  });

  // ------------------------------------------------------------------ export at any point (section 3b)

  on('GET', route('export'), async (request, [id], url) => {
    const visitor = await adult(request);
    let project = await ownProject(visitor, id);
    project = await stages.ensureSpecSeed(project);
    const format = url.searchParams.get('format') || 'zip';
    if (format !== 'md' && format !== 'zip') fail(400, 'bad_request', 'Ask for format=md or format=zip.');
    const include = (url.searchParams.get('include') || '').split(',').map((s) => s.trim());
    const files = await exportFiles(project, { withImports: include.includes('imports'), visitor });
    const stamp = `project-${project.id.slice(0, 8)}`;
    if (format === 'zip') {
      const body = zipFiles(files.map((f) => ({ path: f.path, content: f.content })), ctx.clock.now());
      return new Response(body, { status: 200, headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${stamp}.zip"`, 'x-content-type-options': 'nosniff', ...NO_STORE } });
    }
    const parts = [`# Everything so far: ${stamp}`, '', 'One file with every part of the export. The zip has the same files separately.', ''];
    for (const f of files) {
      if (f.binary) { parts.push(`## ${f.path}`, '', '(A picture or other binary file. It is in the zip export.)', ''); continue; }
      const fence = f.path.endsWith('.md') ? null : f.path.endsWith('.json') ? 'json' : f.path.endsWith('.html') ? 'html' : 'text';
      parts.push(`## ${f.path}`, '', fence ? `\`\`\`\`${fence}\n${f.content}\n\`\`\`\`` : f.content, '');
    }
    return new Response(parts.join('\n'), { status: 200, headers: { 'content-type': 'text/markdown; charset=utf-8', 'content-disposition': `attachment; filename="${stamp}.md"`, 'x-content-type-options': 'nosniff', ...NO_STORE } });
  });

  // The export's files, as of right now. Free: nothing here calls a model. Never other people's data, never the raw
  // imports unless asked, and every value the privacy check found in what the reader brought is masked everywhere.
  // Complete (Dec 12): the whole thread (sections, proposals, queued comments), both coach
  // transcripts, every spec revision, the outside feedback, the debrief when there is one,
  // the budget, and every gift version under gift/v<n>/ (the current one also at gift/,
  // as before). The caller ensured the spec seed, so spec.md/spec.json carry the seeded
  // draft and its meta instead of the empty template.
  async function exportFiles(project, { withImports, visitor = null }) {
    const files = [];
    const add = (path, content, binary = false) => files.push({ path, content, binary });
    const jsonFile = (value) => `${JSON.stringify(value, null, 2).replace(/[<>&]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}\n`;
    add('see.md', await stages.seeFile(project));
    await ensureBackfill(sql, project);
    add('thread.md', threadMarkdown(await allEntries(sql, project.id)));
    const imports = await sql('SELECT id, n, source, kind, text, bytes, kept_bytes, trimmed, file_name, privacy, confirmed, created_at FROM imports WHERE project_id = $1 ORDER BY n', [project.id]);
    const spec = project.spec || {};
    add('spec.md', specMarkdown({ spec: imports.length ? entDeep(spec) : spec, searches: await stages.searches(project.id, 'spec'),
      meta: imports.length && project.spec_meta ? entDeep(project.spec_meta) : (project.spec_meta || null) }));
    // Still the same JSON when parsed, but no raw '<', '>' or '&' (CONTRACT v5 section 2: imports are data everywhere).
    add('spec.json', jsonFile(spec));
    add('spec-meta.json', jsonFile({
      specRev: Number(project.spec_rev || 0), meta: project.spec_meta || null,
      state: specStateView({ spec: project.spec, meta: project.spec_meta || null, revisions: await specRevisions(sql, project.id) }),
    }));
    const revisions = await sql('SELECT rev, hash, source, spec, created_at FROM spec_revisions WHERE project_id = $1 ORDER BY rev', [project.id]);
    add('spec-revisions.json', jsonFile(revisions.map((r) => ({
      rev: Number(r.rev), hash: r.hash, source: r.source, at: new Date(r.created_at).toISOString(), spec: r.spec,
    }))));
    const feedback = await sql('SELECT round, source, text, created_at FROM spec_feedback WHERE project_id = $1 ORDER BY round', [project.id]);
    add('spec-feedback.json', jsonFile(feedback.map((f) => ({
      round: Number(f.round), source: f.source, text: f.text, at: new Date(f.created_at).toISOString(),
    }))));
    add('context.md', contextMarkdown({ assessment: project.assessment, imports: imports.map(importView) }));
    // The Vision Quest coach's gathered context (confirmed, assumed, still open, the conversation).
    add('coach.md', coachMarkdown({ state: coachState(project), assessment: project.assessment }));
    // The Spec coach transcript, with questions, takes and first-response sections.
    const specCoach = Array.isArray(project.coach) ? project.coach : [];
    const coachLines = ['# Spec coach transcript', ''];
    if (!specCoach.length) coachLines.push('No spec coach conversation yet.', '');
    for (const m of specCoach) {
      if (!m || typeof m.text !== 'string') continue;
      coachLines.push(`## ${m.role === 'coach' ? 'Coach' : 'You'}${m.at ? ` ${m.at}` : ''}`, '', ent(m.text), '');
      for (const q of m.questions || []) coachLines.push(`- Question: ${ent(q)}`);
      for (const t of m.takes || []) if (t?.name) coachLines.push(`- Take: ${ent(t.name)}: ${ent(t.summary || '')}`);
      if (m.questions?.length || m.takes?.length) coachLines.push('');
      const sections = m.sections;
      if (sections && typeof sections === 'object') {
        for (const [key, title] of [['established', 'Established'], ['assumptions', 'Assumptions'], ['openQuestions', 'Open questions']]) {
          const items = Array.isArray(sections[key]) ? sections[key].filter((x) => typeof x === 'string' && x.trim()) : [];
          if (!items.length) continue;
          coachLines.push(`### ${title}`, '');
          for (const item of items) coachLines.push(`- ${ent(item)}`);
          coachLines.push('');
        }
      }
    }
    add('spec-coach.md', coachLines.join('\n'));
    add('turns.md', turnsMarkdown(await stages.turnsOf(project.id)));
    add('budget.json', jsonFile(await stages.budgetView(project, visitor)));
    const debrief = (await sql(`SELECT * FROM debriefs WHERE project_id = $1 AND state = 'ready'`, [project.id]))[0];
    if (debrief) {
      const view = debriefView(debrief);
      add('debrief.json', jsonFile(view));
      const lines = ['# Debrief', '', ent(view.label || ''), '', ent(view.summary || ''), ''];
      for (const [title, items] of [['Strengths', view.strengths], ['Improvements', view.improvements]]) {
        if (!items?.length) continue;
        lines.push(`## ${title}`, '');
        for (const item of items) lines.push(`- ${ent(item.observation || '')}${item.action ? ` Next: ${ent(item.action)}` : ''}`);
        lines.push('');
      }
      if (view.nextActions?.length) {
        lines.push('## Next actions', '');
        for (const action of view.nextActions) lines.push(`- ${ent(action)}`);
        lines.push('');
      }
      add('debrief.md', lines.join('\n'));
    }
    // Every gift version, not only the current one. A taken-down or prohibited version
    // is named with why it is withheld, never exported.
    const versions = await sql('SELECT id, n, html, files, taken_down, moderation, summary, created_at FROM versions WHERE project_id = $1 ORDER BY n', [project.id]);
    for (const version of versions) {
      const dir = `gift/v${version.n}`;
      if (version.taken_down || version.moderation === 'prohibited') {
        add(`${dir}/unavailable.txt`, `Version ${version.n} is ${version.taken_down ? 'taken down' : 'blocked by the safety check'}, so its files are not in this export.\n`);
        continue;
      }
      if (version.files) {
        for (const f of await sql('SELECT path, content FROM version_files WHERE version_id = $1 ORDER BY path', [version.id])) {
          const buf = Buffer.from(f.content);
          if (TEXT_FILE.test(f.path)) add(`${dir}/${f.path}`, buf.toString('utf8'));
          else add(`${dir}/${f.path}`, buf, true);
        }
      } else add(`${dir}/index.html`, version.html);
      // The current version also at gift/, where earlier exports put it.
      if (Number(project.current_version) === Number(version.n)) {
        if (version.files) {
          for (const f of await sql('SELECT path, content FROM version_files WHERE version_id = $1 ORDER BY path', [version.id])) {
            const buf = Buffer.from(f.content);
            if (TEXT_FILE.test(f.path)) add(`gift/${f.path}`, buf.toString('utf8'));
            else add(`gift/${f.path}`, buf, true);
          }
        } else add('gift/index.html', version.html);
      }
    }
    if (withImports) {
      for (const i of imports) add(`imports/${String(i.n).padStart(2, '0')}-${i.source.replace(/[^A-Za-z0-9._ -]+/g, '_').replace(/\s+/g, '-').slice(0, 40) || 'import'}.txt`, i.text);
    }
    add('CONTINUE_IN_ANOTHER_AI.md', continuePrompt({ files: files.map((f) => f.path) }));
    // The export tells the reader to paste it into another AI, so every text file and every
    // file path is redacted, binary paths included, not only values found inside the imports
    // themselves. A secret echoed into the spec, the assessment or the coach notes is hidden here too.
    return files.map((f) => (f.binary
      ? { ...f, path: redactSecrets(f.path) }
      : { ...f, path: redactSecrets(f.path), content: redactSecrets(f.content) }));
  }

}
